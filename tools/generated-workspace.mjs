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
//   7. a crate that is also a JS package keeps the JS build/test targets and
//      gets cargo-build / cargo-test (WN-003); its cargo publish is ordered
//      without pulling in the JS package's npm publish (D-WN6)
//
// Unlike tools/e2e-smoke.mjs (a committed, lockfile-frozen fixture), this proves
// the plugin works in the workspace shape Nx itself generates today. It needs
// network access for `create-nx-workspace`.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

// Pull the JSON document out of Nx CLI output. The document starts on its own
// line; Nx banners and ANSI escapes (`\x1b[...`) around it never start a line
// with a bare bracket.
function parseJsonBlock(output, open, close) {
  const start = output.search(new RegExp(`^\\${open}`, "m"));
  const end = output.lastIndexOf(close);
  if (start === -1 || end < start) throw new Error(`no JSON found in output:\n${output}`);
  return JSON.parse(output.slice(start, end + 1));
}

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
  const crates = parseJsonBlock(listed, "[", "]");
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
    return parseJsonBlock(out, "{", "}").affected ?? {};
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

  // WN-003: a crate whose root is also a JS package (napi-rs layout) keeps
  // the JS package's own build/test; nxrust's cargo targets move to cargo-*.
  const bindingDir = join(wsDir, "crates", "engine-js");
  mkdirSync(join(bindingDir, "src"), { recursive: true });
  writeFileSync(
    join(bindingDir, "Cargo.toml"),
    '[package]\nname = "engine_js"\nversion = "0.1.0"\nedition = "2021"\n\n' +
      '[dependencies]\ncore = { path = "../core" }\n',
  );
  writeFileSync(join(bindingDir, "src", "lib.rs"), "pub fn answer() -> u32 { 42 }\n");
  writeFileSync(
    join(bindingDir, "package.json"),
    `${JSON.stringify(
      {
        name: "@nxrust-gen/engine-js",
        version: "0.0.0",
        scripts: { build: "node -e \"console.log('js build')\"", test: "node -e \"console.log('js test')\"" },
      },
      null,
      2,
    )}\n`,
  );
  const rootManifest = join(wsDir, "Cargo.toml");
  const rootToml = readFileSync(rootManifest, "utf8");
  const membersAt = rootToml.indexOf("members = [");
  if (membersAt === -1) throw new Error(`no workspace members array in:\n${rootToml}`);
  const insertAt = membersAt + "members = [".length;
  writeFileSync(
    rootManifest,
    `${rootToml.slice(0, insertAt)}\n\t'crates/engine-js',${rootToml.slice(insertAt)}`,
  );
  const pnpmWorkspace = join(wsDir, "pnpm-workspace.yaml");
  const pnpmWorkspaceYaml = existsSync(pnpmWorkspace) ? readFileSync(pnpmWorkspace, "utf8") : "";
  writeFileSync(
    pnpmWorkspace,
    pnpmWorkspaceYaml.includes("packages:")
      ? pnpmWorkspaceYaml.replace("packages:", 'packages:\n  - "crates/engine-js"')
      : `packages:\n  - "crates/engine-js"\n${pnpmWorkspaceYaml}`,
  );
  run("pnpm", nx("reset"));

  const shownBinding = capture("pnpm", nx("show", "project", "@nxrust-gen/engine-js", "--json"));
  const binding = parseJsonBlock(shownBinding, "{", "}");
  const executorOf = (name) => binding.targets?.[name]?.executor;
  if (
    executorOf("cargo-test") !== "@eddacraft/nxrust:test" ||
    executorOf("cargo-build") !== "@eddacraft/nxrust:build" ||
    executorOf("test")?.startsWith("@eddacraft/nxrust:") ||
    executorOf("build")?.startsWith("@eddacraft/nxrust:") ||
    // A publishable binding crate's cargo publish must not claim the JS
    // package's nx-release-publish (D-WN6).
    executorOf("nx-release-publish")?.startsWith("@eddacraft/nxrust:") ||
    executorOf("cargo-release-publish") !== "@eddacraft/nxrust:release-publish" ||
    binding.metadata?.nxrust?.backsJsPackage !== true
  ) {
    throw new Error(`JS-backed crate targets are wrong: ${JSON.stringify(binding.targets)}`);
  }
  // The binding is named after its JS package, yet its cargo path dependency
  // on `core` must still be a graph edge (so `^rustSources` and affected work).
  const graphWithBinding = join(workRoot, "graph-binding.json");
  run("pnpm", nx("graph", `--file=${graphWithBinding}`));
  const bindingDeps =
    JSON.parse(readFileSync(graphWithBinding, "utf8")).graph.dependencies["@nxrust-gen/engine-js"] ?? [];
  if (!bindingDeps.some((dep) => dep.target === "core")) {
    throw new Error(`expected @nxrust-gen/engine-js -> core edge, got ${JSON.stringify(bindingDeps)}`);
  }
  const listedBinding = parseJsonBlock(
    capture("pnpm", nx("g", "@eddacraft/nxrust:list", "engine_js", "--json")),
    "[",
    "]",
  );
  if (
    listedBinding.length !== 1 ||
    listedBinding[0].backsJsPackage !== true ||
    JSON.stringify(listedBinding[0].workspaceDependencies) !== JSON.stringify(["core"])
  ) {
    throw new Error(`unexpected list output for engine_js: ${JSON.stringify(listedBinding)}`);
  }
  run("pnpm", nx("run", "@nxrust-gen/engine-js:cargo-test", "--output-style=static"));
  const testRun = capture("pnpm", nx("run", "@nxrust-gen/engine-js:test", "--output-style=static"));
  if (!testRun.includes("js test")) {
    process.stdout.write(testRun);
    throw new Error("the JS package's own test script did not run for nx run <binding>:test");
  }
  console.log("generated-workspace: JS-backed crate keeps JS build/test, cargo-* for cargo OK");

  // D-WN6 publish ordering: a plain crate depending on a JS-backed crate
  // must schedule that crate's *cargo* publish, never the JS package's npm
  // nx-release-publish, and a --dryRun must reach every dependency publish.
  // Only the task graph is computed (`--graph`); nothing is published.
  const cliToml = readFileSync(cliManifest, "utf8");
  writeFileSync(
    cliManifest,
    cliToml.replace('core = { path = "../core" }\n', 'core = { path = "../core" }\nengine_js = { path = "../engine-js" }\n'),
  );
  // The binding's JS side also depends on a public workspace JS package
  // (`util`, npm nx-release-publish). That edge is real in the Nx graph but
  // must never be reached by a cargo publish.
  const utilDir = join(wsDir, "packages", "util");
  mkdirSync(utilDir, { recursive: true });
  writeFileSync(
    join(utilDir, "package.json"),
    `${JSON.stringify({ name: "@nxrust-gen/util", version: "0.0.0" }, null, 2)}\n`,
  );
  const bindingPackageJson = join(bindingDir, "package.json");
  const bindingPackage = JSON.parse(readFileSync(bindingPackageJson, "utf8"));
  bindingPackage.dependencies = { "@nxrust-gen/util": "workspace:*" };
  writeFileSync(bindingPackageJson, `${JSON.stringify(bindingPackage, null, 2)}\n`);
  writeFileSync(
    pnpmWorkspace,
    readFileSync(pnpmWorkspace, "utf8").replace("packages:", 'packages:\n  - "packages/util"'),
  );
  run("pnpm", nx("reset"));
  const bindingGraphFile = join(workRoot, "graph-util.json");
  run("pnpm", nx("graph", `--file=${bindingGraphFile}`));
  const bindingEdges =
    JSON.parse(readFileSync(bindingGraphFile, "utf8")).graph.dependencies["@nxrust-gen/engine-js"] ?? [];
  if (!bindingEdges.some((dep) => dep.target === "@nxrust-gen/util")) {
    throw new Error(`fixture setup: expected engine-js -> util JS edge, got ${JSON.stringify(bindingEdges)}`);
  }
  if (executorOf("nx-release-publish") !== "@nx/js:release-publish") {
    throw new Error(`expected the public JS package to own nx-release-publish: ${executorOf("nx-release-publish")}`);
  }
  const taskGraphFile = join(workRoot, "publish-task-graph.json");
  run("pnpm", nx("run", "cli:nx-release-publish", "--dryRun", `--graph=${taskGraphFile}`));
  const taskGraphJson = JSON.parse(readFileSync(taskGraphFile, "utf8"));
  const taskGraph = taskGraphJson.tasks ?? taskGraphJson;
  const taskIds = Object.keys(taskGraph.tasks).sort();
  const expectedTasks = [
    "@nxrust-gen/engine-js:cargo-release-publish",
    "cli:nx-release-publish",
    "core:nx-release-publish",
  ];
  if (JSON.stringify(taskIds) !== JSON.stringify(expectedTasks)) {
    throw new Error(`publish task graph: expected ${JSON.stringify(expectedTasks)}, got ${JSON.stringify(taskIds)}`);
  }
  for (const [id, task] of Object.entries(taskGraph.tasks)) {
    if (task.overrides?.dryRun !== true) {
      throw new Error(`--dryRun was not forwarded to ${id}: ${JSON.stringify(task.overrides)}`);
    }
  }
  console.log("generated-workspace: publish ordering is cargo-only and dry-run forwarded OK");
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
