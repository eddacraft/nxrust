import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const packDir = join(root, ".e2e-pack");
const fixtureDir = join(root, "e2e", "fixture");
const fixturePackage = join(fixtureDir, "package.json");
const fixtureNxJson = join(fixtureDir, "nx.json");
const fixtureToolchain = join(fixtureDir, "rust-toolchain.toml");

// Derive the tarball name from package.json so version bumps don't break the
// e2e smoke. `pnpm pack` writes `<scope-stripped>-<name>-<version>.tgz`.
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const tarballName = `${pkg.name.replace("@", "").replace("/", "-")}-${pkg.version}.tgz`;
const tarball = `../../.e2e-pack/${tarballName}`;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  }
}

// Like `run`, but captures stdout so the caller can assert on command output.
function capture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr ?? "");
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  }
  return result.stdout ?? "";
}

rmSync(packDir, { recursive: true, force: true });
rmSync(join(fixtureDir, ".nx"), { recursive: true, force: true });
rmSync(join(fixtureDir, "node_modules", "@eddacraft", "nxrust"), {
  recursive: true,
  force: true,
});
// The packed tarball keeps the same file name across builds, so pnpm would
// otherwise reuse a previously extracted copy from the fixture's virtual store
// and silently test a stale build. Drop every extracted nxrust entry.
const virtualStore = join(fixtureDir, "node_modules", ".pnpm");
if (existsSync(virtualStore)) {
  for (const entry of readdirSync(virtualStore)) {
    if (entry.startsWith("@eddacraft+nxrust@")) {
      rmSync(join(virtualStore, entry), { recursive: true, force: true });
    }
  }
}

// NXRUST_E2E_NX_VERSION runs the same smoke against another supported Nx major
// (the compat CI matrix). Unset, the fixture's locked Nx version is used.
const nxVersionOverride = process.env.NXRUST_E2E_NX_VERSION?.trim();
if (nxVersionOverride && !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(nxVersionOverride)) {
  throw new Error(`NXRUST_E2E_NX_VERSION must be an exact Nx version, got ${nxVersionOverride}`);
}

run("pnpm", ["pack", "--pack-destination", packDir]);
run("pnpm", ["install", "--frozen-lockfile"], { cwd: fixtureDir });
// Keep registry dependencies frozen, then install the freshly packed local
// tarball without writing it to the lockfile. The tarball integrity is not
// stable across machines because it is generated during the current run.
const fixturePackageBeforeTarballInstall = readFileSync(fixturePackage);
const lockedNx = JSON.parse(fixturePackageBeforeTarballInstall.toString()).devDependencies.nx;
const expectedNx = nxVersionOverride || lockedNx;
try {
  // Install the plugin with @nx/devkit aligned to nx, as `nx add` / `nx migrate`
  // leave a real workspace; otherwise pnpm auto-installs the newest devkit the
  // peer range allows. The aligned devkit also backs the declaration check.
  run(
    "pnpm",
    [
      "add",
      "--save-dev",
      "--lockfile=false",
      tarball,
      `nx@${expectedNx}`,
      `@nx/devkit@${expectedNx}`,
    ],
    { cwd: fixtureDir },
  );
} finally {
  writeFileSync(fixturePackage, fixturePackageBeforeTarballInstall);
}
const nxVersionOutput = capture("pnpm", ["exec", "nx", "--version"], { cwd: fixtureDir });
console.log(`e2e: running against ${nxVersionOutput.trim().split("\n").join(" | ")}`);
const fixtureNode = capture("node", ["--version"], { cwd: fixtureDir }).trim();
console.log(`e2e: node ${fixtureNode}`);
if (process.env.NXRUST_E2E_NODE_VERSION && fixtureNode !== `v${process.env.NXRUST_E2E_NODE_VERSION}`) {
  throw new Error(`expected node v${process.env.NXRUST_E2E_NODE_VERSION}, got ${fixtureNode}`);
}
// Assert the fixture-local Nx exactly (not the "Global:" line, not a prefix),
// both for an override and for the locked default, so a leftover override in
// node_modules can never pass as the locked version.
const localNx = nxVersionOutput.match(/Local:\s+v(\S+)/)?.[1];
if (localNx !== expectedNx) {
  throw new Error(`expected fixture-local Nx ${expectedNx}, got ${localNx ?? "none"}:\n${nxVersionOutput}`);
}

// Mirror a real install: `nx add @eddacraft/nxrust` runs the init generator,
// which registers the `rustSources`/`rustWorkspace` named inputs that every
// inferred target references. Without it the graph fails to load with
// "rustSources is an invalid fileset". Snapshot the committed fixture files
// first so a local run leaves no diff behind, restoring them in `finally`.
// The published declarations must type-check against this Nx's @nx/devkit:
// Nx 22 only exports the `CreateNodesV2` names, Nx 24 deprecates them. Only
// errors in the consumer or in nxrust's own .d.ts count — Nx's own
// declarations are not strict-clean and are not ours to judge.
const typesDir = join(fixtureDir, ".types-check");
rmSync(typesDir, { recursive: true, force: true });
mkdirSync(typesDir, { recursive: true });
try {
  writeFileSync(
    join(typesDir, "consumer.ts"),
    [
      'import type { CreateDependencies, CreateNodesV2, NxPluginV2 } from "@nx/devkit";',
      'import { createDependencies, createNodes, createNodesV2 } from "@eddacraft/nxrust";',
      "const viaCanonical: CreateNodesV2 = createNodes;",
      "const viaAlias: CreateNodesV2 = createNodesV2;",
      "const deps: CreateDependencies = createDependencies;",
      "const plugin: NxPluginV2 = { name: \"@eddacraft/nxrust\", createNodes, createNodesV2, createDependencies };",
      "// @ts-expect-error -- the export must be strongly typed, never `any`",
      "const notAny: number = createNodes;",
      "export { viaCanonical, viaAlias, deps, plugin, notAny };",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(typesDir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        module: "commonjs",
        moduleResolution: "node",
        target: "ES2022",
        types: [],
      },
      files: ["consumer.ts"],
    }),
  );
  const tsc = spawnSync(
    process.execPath,
    [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", typesDir],
    { cwd: fixtureDir, encoding: "utf8" },
  );
  const ours = `${tsc.stdout ?? ""}${tsc.stderr ?? ""}`
    .split("\n")
    .filter((line) => /consumer\.ts|@eddacraft[+/]nxrust/.test(line));
  if (ours.length > 0) {
    throw new Error(`published declarations do not type-check against Nx ${expectedNx}:\n${ours.join("\n")}`);
  }
  console.log(`e2e: declarations type-check against @nx/devkit ${expectedNx} OK`);
} finally {
  rmSync(typesDir, { recursive: true, force: true });
}

const fixtureNxJsonBefore = readFileSync(fixtureNxJson);
try {
  run("pnpm", ["exec", "nx", "g", "@eddacraft/nxrust:init", "--skipFormat", "--no-interactive"], {
    cwd: fixtureDir,
  });
  run("pnpm", ["exec", "nx", "run", "smoke:check", "--skip-nx-cache"], {
    cwd: fixtureDir,
  });

  // GRAPH-001: the smoke crate declares `[package.metadata.nxrust] tags` and
  // has no project.json, so the inferred Nx project must surface those tags
  // end-to-end through `nx show project`.
  const shown = capture("pnpm", ["exec", "nx", "show", "project", "smoke", "--json"], {
    cwd: fixtureDir,
  });
  const project = JSON.parse(shown.slice(shown.indexOf("{"), shown.lastIndexOf("}") + 1));
  const expectedTags = ["cargo", "scope:smoke"];
  const missing = expectedTags.filter((tag) => !(project.tags ?? []).includes(tag));
  if (missing.length > 0) {
    throw new Error(
      `nx show project smoke is missing inferred tags ${JSON.stringify(missing)}; ` +
        `got ${JSON.stringify(project.tags ?? [])}`,
    );
  }
  console.log(`e2e: inferred tags OK — ${JSON.stringify(project.tags)}`);

  // TARGETS-001: the smoke crate is a publishable library with no
  // project.json, so the inferred target set must surface EXACTLY — no
  // missing targets, and no extras (`run` is binary-only and must NOT
  // appear; an unexpected target is a contract change that needs a
  // deliberate minor bump per D-008).
  const expectedTargets = [
    "build",
    "check",
    "clippy",
    "lint",
    "fmt",
    "fmt-check",
    "test",
    "nx-release-publish",
  ].sort();
  const targetNames = Object.keys(project.targets ?? {}).sort();
  if (JSON.stringify(targetNames) !== JSON.stringify(expectedTargets)) {
    throw new Error(
      `nx show project smoke inferred target set mismatch; ` +
        `expected ${JSON.stringify(expectedTargets)}, got ${JSON.stringify(targetNames)}`,
    );
  }
  console.log(`e2e: inferred target set OK — ${JSON.stringify(targetNames)}`);

  // TARGETS-002: the smoke crate declares
  // `[package.metadata.nxrust.targets.test] all-features = true`; that
  // default must reach the inferred test target's options, while the cargo
  // package pin stays in place.
  const testOptions = project.targets.test.options ?? {};
  if (testOptions["all-features"] !== true || testOptions.package !== "smoke") {
    throw new Error(
      `nx show project smoke test target options missing metadata defaults; ` +
        `got ${JSON.stringify(testOptions)}`,
    );
  }
  console.log(`e2e: inferred target option overrides OK — ${JSON.stringify(testOptions)}`);

  // LIST-001: the read-only crate listing runs on every supported Nx major and
  // agrees with the inferred graph.
  const listed = capture("pnpm", ["exec", "nx", "g", "@eddacraft/nxrust:list", "--json"], {
    cwd: fixtureDir,
  });
  // The JSON array starts on its own line; ANSI escapes never start a line with "[".
  const listStart = listed.search(/^\[/m);
  const crates = JSON.parse(listed.slice(listStart, listed.lastIndexOf("]") + 1));
  const smoke = crates.find((c) => c.project === "smoke");
  if (!smoke || smoke.cargoPackage !== "smoke" || !smoke.targets.includes("check")) {
    throw new Error(`nxrust:list did not report the smoke crate; got ${JSON.stringify(crates)}`);
  }
  console.log(`e2e: list OK — ${crates.map((c) => c.project).join(", ")}`);
} catch (error) {
  console.error(String(error.message ?? error));
  process.exitCode = 1;
} finally {
  writeFileSync(fixtureNxJson, fixtureNxJsonBefore);
  // `init` creates rust-toolchain.toml in the fixture; drop it so the working
  // tree stays clean (the fixture is intentionally toolchain-file-free).
  rmSync(fixtureToolchain, { force: true });
}
