// Generated-workspace integration proof.
//
// Creates a brand-new Nx workspace with `create-nx-workspace` at the Nx version
// nxrust is developed against (or NXRUST_GEN_NX_VERSION), installs the freshly
// packed nxrust tarball, and walks the adoption path a real consumer takes:
//
//   1. `nx g @eddacraft/nxrust:init`   — registers the plugin + named inputs
//   2. `nx g @eddacraft/nxrust:library` / `:binary` — scaffolds two crates
//   3. a Cargo path dependency cli -> core must surface as an Nx graph edge
//   4. `nx run-many` over the cacheable targets passes, and a second run is
//      served entirely from the Nx cache
//   5. the read-only `doctor` and `list` generators report the workspace
//   6. `nx affected --explain` attributes a crate edit and a Cargo.lock edit
//      to the right crates (AFFECTED-001, Nx 23+)
//
// Unlike tools/e2e-smoke.mjs (a committed, lockfile-frozen fixture), this proves
// the plugin works in the workspace shape Nx itself generates today. It needs
// network access for `create-nx-workspace`.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const installedNx = JSON.parse(
  readFileSync(join(root, "node_modules", "nx", "package.json"), "utf8"),
).version;
const nxVersion = process.env.NXRUST_GEN_NX_VERSION?.trim() || installedNx;
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(nxVersion)) {
  throw new Error(`NXRUST_GEN_NX_VERSION must be an exact Nx version, got ${nxVersion}`);
}

const workRoot = mkdtempSync(join(tmpdir(), "nxrust-generated-"));
const packDir = join(workRoot, "pack");
const wsName = "nxrust-gen";
const wsDir = join(workRoot, wsName);
const tarball = join(
  packDir,
  `${pkg.name.replace("@", "").replace("/", "-")}-${pkg.version}.tgz`,
);

// CLAUDECODE / OPENCODE switch create-nx-workspace into NDJSON "AI agent" mode;
// strip them so the run behaves like a human-driven CI invocation.
const childEnv = { ...process.env, NX_DAEMON: "false", CI: "true" };
delete childEnv.CLAUDECODE;
delete childEnv.OPENCODE;

function run(command, args, cwd = wsDir) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: childEnv,
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  }
}

function capture(command, args, cwd = wsDir) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32",
    env: childEnv,
  });
  if (result.status !== 0) {
    process.stdout.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  }
  return result.stdout ?? "";
}

const nx = (...args) => ["exec", "nx", ...args];

try {
  console.log(`generated-workspace: Nx ${nxVersion} in ${workRoot}`);
  run("pnpm", ["pack", "--pack-destination", packDir], root);
  run(
    "npx",
    [
      "-y",
      `create-nx-workspace@${nxVersion}`,
      wsName,
      "--preset=apps",
      "--pm=pnpm",
      "--nxCloud=skip",
      "--skipGit",
      "--aiAgents=none",
      "--formatter=none",
      "--interactive=false",
    ],
    workRoot,
  );
  run("pnpm", ["add", "--save-dev", tarball]);

  run("pnpm", nx("g", "@eddacraft/nxrust:init", "--no-interactive"));
  const nxJson = JSON.parse(readFileSync(join(wsDir, "nx.json"), "utf8"));
  if (!(nxJson.plugins ?? []).includes("@eddacraft/nxrust")) {
    throw new Error(`init did not register the plugin: ${JSON.stringify(nxJson.plugins)}`);
  }
  if (!nxJson.namedInputs?.rustSources || !nxJson.namedInputs?.rustWorkspace) {
    throw new Error("init did not register the rustSources/rustWorkspace named inputs");
  }
  console.log("generated-workspace: init registered plugin + named inputs OK");

  run("pnpm", nx("g", "@eddacraft/nxrust:library", "core", "--no-interactive"));
  run("pnpm", nx("g", "@eddacraft/nxrust:binary", "cli", "--no-interactive"));

  const cliManifest = join(wsDir, "crates", "cli", "Cargo.toml");
  const manifest = readFileSync(cliManifest, "utf8");
  if (!manifest.includes("[dependencies]\n")) {
    throw new Error(`unexpected generated binary manifest:\n${manifest}`);
  }
  writeFileSync(
    cliManifest,
    manifest.replace("[dependencies]\n", '[dependencies]\ncore = { path = "../core" }\n'),
  );

  const projects = JSON.parse(capture("pnpm", nx("show", "projects", "--json")));
  for (const name of ["core", "cli"]) {
    if (!projects.includes(name)) {
      throw new Error(`nx show projects is missing ${name}: ${JSON.stringify(projects)}`);
    }
  }

  const graphFile = join(workRoot, "graph.json");
  run("pnpm", nx("graph", `--file=${graphFile}`));
  const graph = JSON.parse(readFileSync(graphFile, "utf8")).graph;
  const cliDeps = graph.dependencies.cli ?? [];
  if (!cliDeps.some((dep) => dep.target === "core")) {
    throw new Error(`expected a cli -> core graph edge, got ${JSON.stringify(cliDeps)}`);
  }
  console.log("generated-workspace: inferred projects + cargo path-dep edge OK");

  const targets = ["check", "test", "build", "clippy", "fmt-check"];
  const runMany = nx("run-many", "-t", ...targets, "--output-style=static");
  run("pnpm", runMany);
  const second = capture("pnpm", runMany);
  const cacheLine = second.match(/Cache:\s+(\d+)\/(\d+) hit/);
  const allFromCache =
    /read the output from the cache instead of running the command for (\d+) out of \1 tasks/.test(
      second,
    ) ||
    (cacheLine !== null && cacheLine[1] === cacheLine[2]);
  if (!allFromCache) {
    process.stdout.write(second);
    throw new Error("second run-many was not served entirely from the Nx cache");
  }
  console.log(`generated-workspace: run-many ${targets.join(",")} cached on re-run OK`);

  const doctor = capture("pnpm", nx("g", "@eddacraft/nxrust:doctor"));
  if (!doctor.includes("no cross-language")) {
    process.stdout.write(doctor);
    throw new Error("doctor reported findings on a clean generated workspace");
  }
  console.log("generated-workspace: doctor clean OK");

  // LIST-001: the read-only crate listing reflects the generated crates.
  const listed = capture("pnpm", nx("g", "@eddacraft/nxrust:list", "--json"));
  const crates = JSON.parse(listed.slice(listed.indexOf("["), listed.lastIndexOf("]") + 1));
  const cli = crates.find((c) => c.project === "cli");
  const core = crates.find((c) => c.project === "core");
  if (
    crates.length !== 2 ||
    cli?.kind !== "binary" ||
    core?.kind !== "library" ||
    JSON.stringify(cli.workspaceDependencies) !== JSON.stringify(["core"])
  ) {
    throw new Error(`unexpected nxrust:list output: ${JSON.stringify(crates)}`);
  }
  console.log("generated-workspace: list crates OK");

  // AFFECTED-001: Nx 23+ explains affected tasks natively (`--explain`). Prove
  // nxrust's inferred inputs give it the right answers: a crate source edit
  // reaches the crate and its dependents, and a Cargo.lock edit reaches every
  // crate through the `rustWorkspace` named input.
  const gitArgs = ["-c", "user.name=nxrust-e2e", "-c", "user.email=nxrust-e2e@example.invalid"];
  run("git", ["init", "-q", "-b", "main"]);
  run("git", ["add", "-A"]);
  run("git", [...gitArgs, "commit", "-q", "-m", "generated workspace"]);

  const explain = () => {
    const out = capture("pnpm", nx("affected", "-t", "check", "--explain=stdout"));
    return JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1)).affected ?? {};
  };
  const assertAffected = (label, affected, expected) => {
    const got = Object.keys(affected).sort();
    if (JSON.stringify(got) !== JSON.stringify([...expected].sort())) {
      throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`);
    }
  };

  const coreLib = join(wsDir, "crates", "core", "src", "lib.rs");
  const coreSource = readFileSync(coreLib, "utf8");
  writeFileSync(coreLib, `${coreSource}\n// touched\n`);
  const sourceEdit = explain();
  assertAffected("core source edit", sourceEdit, ["cli:check", "core:check"]);
  if (!sourceEdit["core:check"].some((r) => r.kind === "input-file")) {
    throw new Error(`core:check should be affected by its own input file: ${JSON.stringify(sourceEdit)}`);
  }
  writeFileSync(coreLib, coreSource);

  const lockfile = join(wsDir, "Cargo.lock");
  const lockSource = readFileSync(lockfile, "utf8");
  writeFileSync(lockfile, `${lockSource}\n# touched\n`);
  const lockEdit = explain();
  assertAffected("Cargo.lock edit", lockEdit, ["cli:check", "core:check"]);
  for (const reasons of Object.values(lockEdit)) {
    if (!reasons.some((r) => r.kind === "input-file" && r.file === "Cargo.lock")) {
      throw new Error(`Cargo.lock should be the input-file reason: ${JSON.stringify(lockEdit)}`);
    }
  }
  writeFileSync(lockfile, lockSource);
  console.log("generated-workspace: nx affected --explain reasons OK");
  console.log(`generated-workspace: PASS (Nx ${nxVersion})`);
} catch (error) {
  console.error(String(error.message ?? error));
  console.error(`generated-workspace: workspace kept for inspection at ${workRoot}`);
  process.exitCode = 1;
} finally {
  if (process.exitCode !== 1 && !process.env.NXRUST_GEN_KEEP) {
    rmSync(workRoot, { recursive: true, force: true });
  }
}
