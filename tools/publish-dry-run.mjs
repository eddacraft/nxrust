// Intercepted publish proof (D-WN6): runs real Nx publish tasks against a
// throwaway mixed Rust/JS workspace with `cargo publish` and npm/pnpm publish
// replaced by recording shims, and asserts every publish Nx actually invokes
// is a dry run and that cargo publishes never pull in an npm publish.
//
// No registry can be mutated: the shims never forward a `publish` (or any
// registry-writing command) to the real tool, they reject a publish without
// `--dry-run`, and npm/cargo registries point at an unroutable address.
//
// Workspace shape (Nx version from NXRUST_PUBLISH_NX_VERSION, default: the
// version nxrust is developed against):
//   crates/core       plain library crate
//   crates/cli        plain binary crate: depends on core + engine_js
//   crates/engine-js  JS-backed crate (napi-rs layout): public JS package
//                     `@pub/engine-js` with `nx.name = engine-binding` (F4),
//                     depending on the workspace JS package `@pub/util`
//   packages/util     plain public JS package
//
// Scenarios:
//   S1 nx run cli:nx-release-publish --dryRun
//   S2 nx run engine-binding:nx-release-publish --dryRun   (npm root)
//   S3 NX_DRY_RUN=true nx run cli:nx-release-publish       (release-style env)
//   S4 nx run-many -t nx-release-publish cargo-release-publish --dryRun
//
// `nx release publish` itself is not exercised: it needs Rust version
// actions for crates, which nxrust does not ship yet (module 08).

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const root = process.cwd();
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const installedNx = JSON.parse(
  readFileSync(join(root, "node_modules", "nx", "package.json"), "utf8"),
).version;
const nxVersion = process.env.NXRUST_PUBLISH_NX_VERSION?.trim() || installedNx;
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(nxVersion)) {
  throw new Error(`NXRUST_PUBLISH_NX_VERSION must be an exact Nx version, got ${nxVersion}`);
}

const workRoot = mkdtempSync(join(tmpdir(), "nxrust-publish-"));
const ws = join(workRoot, "ws");
const shimDir = join(workRoot, "shims");
const publishLog = join(workRoot, "publish.log");
const tarball = join(
  workRoot,
  "pack",
  `${pkg.name.replace("@", "").replace("/", "-")}-${pkg.version}.tgz`,
);

const baseEnv = { ...process.env, NX_DAEMON: "false", CI: "true", NX_NO_CLOUD: "true" };
delete baseEnv.CLAUDECODE;
delete baseEnv.OPENCODE;
delete baseEnv.NX_DRY_RUN;
delete baseEnv.CARGO_REGISTRY_TOKEN;
delete baseEnv.NPM_TOKEN;
delete baseEnv.NODE_AUTH_TOKEN;

// The real tool a shim forwards non-publish commands to. NXRUST_REAL_<TOOL>
// (e.g. NXRUST_REAL_PNPM=/path/to/pnpm.cjs) pins an installed entrypoint so a
// wrapper such as \`npx pnpm@x\` never hits the (deliberately unroutable)
// registry while the shims are active.
function realTool(tool) {
  const pinned = process.env[`NXRUST_REAL_${tool.toUpperCase()}`];
  return pinned && existsSync(pinned) ? pinned : which(tool);
}

function which(tool) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const candidate = join(dir, tool);
    if (dir && existsSync(candidate)) return candidate;
  }
  throw new Error(`${tool} not found on PATH`);
}

function run(command, args, cwd, env = baseEnv) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env, timeout: 600000 });
  if (result.error) throw new Error(`${command} ${args.join(" ")}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  }
}

function write(path, content) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`);
}

// A recording shim: registry-writing subcommands are logged and answered
// locally, never forwarded; everything else (cargo metadata/build, pnpm
// --version, ...) runs the real tool.
function writeShim(tool, realPath) {
  const shim = join(shimDir, tool);
  write(
    shim,
    `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const writes = ["publish", "unpublish", "dist-tag", "owner", "yank", "login", "adduser"];
// Any registry-writing subcommand anywhere in argv counts: option values
// (e.g. \`cargo --color always publish\`) must not hide it.
if (args.some((a) => writes.includes(a))) {
  const dry = args.includes("--dry-run");
  appendFileSync(${JSON.stringify(publishLog)}, JSON.stringify({ tool: ${JSON.stringify(tool)}, args, dry, cwd: process.cwd() }) + "\\n");
  if (!dry) {
    console.error("[publish-shim] REFUSED live " + ${JSON.stringify(tool)} + " " + args.join(" "));
    process.exit(1);
  }
  if (${JSON.stringify(tool)} !== "cargo") {
    // npm/pnpm publish --json output that @nx/js parses.
    console.log(JSON.stringify({ id: "shim@0.0.0", name: "shim", version: "0.0.0", size: 1, unpackedSize: 1, filename: "shim-0.0.0.tgz", shasum: "0", integrity: "sha512-shim", files: [], bundled: [], entryCount: 0 }));
  }
  process.exit(0);
}
const real = ${JSON.stringify(realPath)};
const viaNode = /\.(c|m)?js$/.test(real);
const result = spawnSync(viaNode ? process.execPath : real, viaNode ? [real, ...args] : args, {
  stdio: "inherit",
  timeout: 300000,
});
if (result.error) console.error("[publish-shim] " + result.error.message);
process.exit(result.status ?? 1);
`,
  );
  chmodSync(shim, 0o755);
}

function readLog() {
  if (!existsSync(publishLog)) return [];
  return readFileSync(publishLog, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function cargoPackageOf(entry) {
  const i = entry.args.indexOf("-p");
  return i === -1 ? undefined : entry.args[i + 1];
}

try {
  console.log(`publish-dry-run: Nx ${nxVersion}, node ${process.version}, in ${workRoot}`);
  run("pnpm", ["pack", "--pack-destination", join(workRoot, "pack")], root);

  // --- workspace -----------------------------------------------------------
  write(join(ws, "package.json"), {
    name: "@pub/source",
    private: true,
    devDependencies: {
      nx: nxVersion,
      "@nx/js": nxVersion,
      "@nx/devkit": nxVersion,
      "@eddacraft/nxrust": `file:${tarball}`,
    },
  });
  write(join(ws, "pnpm-workspace.yaml"), 'packages:\n  - "crates/engine-js"\n  - "packages/util"\n');
  write(join(ws, "nx.json"), {
    plugins: ["@eddacraft/nxrust"],
  });
  write(
    join(ws, "Cargo.toml"),
    '[workspace]\nresolver = "2"\nmembers = ["crates/core", "crates/cli", "crates/engine-js"]\n',
  );
  write(
    join(ws, "crates/core/Cargo.toml"),
    '[package]\nname = "core"\nversion = "0.1.0"\nedition = "2021"\nlicense = "MIT"\ndescription = "core"\n',
  );
  write(join(ws, "crates/core/src/lib.rs"), "pub fn core() -> u32 { 1 }\n");
  write(
    join(ws, "crates/engine-js/Cargo.toml"),
    '[package]\nname = "engine_js"\nversion = "0.1.0"\nedition = "2021"\nlicense = "MIT"\ndescription = "binding"\n\n' +
      '[dependencies]\ncore = { path = "../core", version = "0.1.0" }\n',
  );
  write(join(ws, "crates/engine-js/src/lib.rs"), "pub fn answer() -> u32 { core::core() }\n");
  write(join(ws, "crates/engine-js/package.json"), {
    name: "@pub/engine-js",
    version: "0.1.0",
    nx: { name: "engine-binding" },
    dependencies: { "@pub/util": "workspace:*" },
  });
  write(
    join(ws, "crates/cli/Cargo.toml"),
    '[package]\nname = "cli"\nversion = "0.1.0"\nedition = "2021"\nlicense = "MIT"\ndescription = "cli"\n\n' +
      '[dependencies]\ncore = { path = "../core", version = "0.1.0" }\nengine_js = { path = "../engine-js", version = "0.1.0" }\n',
  );
  write(join(ws, "crates/cli/src/main.rs"), "fn main() { println!(\"{}\", engine_js::answer()); }\n");
  write(join(ws, "packages/util/package.json"), { name: "@pub/util", version: "0.1.0" });

  run("pnpm", ["install", "--no-frozen-lockfile"], ws);
  run("cargo", ["generate-lockfile", "--offline"], ws);
  // The nx CLI entry moved between majors (bin/ vs dist/bin/); ask package.json.
  const nxPackage = JSON.parse(readFileSync(join(ws, "node_modules", "nx", "package.json"), "utf8"));
  const nxBin = join(ws, "node_modules", "nx", typeof nxPackage.bin === "string" ? nxPackage.bin : nxPackage.bin.nx);
  // nxrust init: registers the rustSources/rustWorkspace named inputs.
  run(process.execPath, [nxBin, "g", "@eddacraft/nxrust:init", "--skipFormat", "--no-interactive"], ws);

  // --- shims: registry writes are recorded, never performed ---------------
  mkdirSync(shimDir, { recursive: true });
  for (const tool of ["cargo", "npm", "pnpm"]) writeShim(tool, realTool(tool));
  const shimEnv = {
    ...baseEnv,
    PATH: `${shimDir}${delimiter}${process.env.PATH}`,
    npm_config_registry: "http://127.0.0.1:9/",
    NPM_CONFIG_REGISTRY: "http://127.0.0.1:9/",
    npm_config_fetch_retries: "0",
    npm_config_fetch_timeout: "2000",
    CARGO_REGISTRIES_CRATES_IO_PROTOCOL: "sparse",
    CARGO_NET_OFFLINE: "true",
  };
  const nx = (args, extraEnv = {}) => {
    const result = spawnSync(process.execPath, [nxBin, ...args], {
      cwd: ws,
      encoding: "utf8",
      env: { ...shimEnv, ...extraEnv },
      timeout: 300000,
      maxBuffer: 64 * 1024 * 1024,
    });
    const timedOut = result.error ? ` [${result.error.message}]` : "";
    return { status: result.status, out: `${result.stdout ?? ""}${result.stderr ?? ""}${timedOut}` };
  };

  const shown = nx(["show", "project", "engine-binding", "--json"]);
  if (shown.status !== 0 || !shown.out.includes("cargo-release-publish")) {
    process.stdout.write(shown.out);
    throw new Error("expected engine-binding (nx.name) to carry cargo-release-publish");
  }

  const failures = [];
  const scenario = (label, args, expect) => {
    rmSync(publishLog, { force: true });
    const result = nx([...args, "--output-style=static"], expect.env);
    const entries = readLog();
    const live = entries.filter((e) => !e.dry);
    const cargo = entries.filter((e) => e.tool === "cargo").map(cargoPackageOf).sort();
    // npm/pnpm publish name the package directory as an argument (or run in it).
    const npm = entries
      .filter((e) => e.tool !== "cargo")
      .map((e) => (e.args.find((a) => a.startsWith(`${ws}/`)) ?? e.cwd).replace(`${ws}/`, ""))
      .sort();
    console.log(
      `publish-dry-run: ${label}: exit ${result.status}; cargo publish ${JSON.stringify(cargo)}; ` +
        `npm/pnpm publish ${JSON.stringify(npm)}; live attempts ${live.length}`,
    );
    for (const entry of live) {
      failures.push(`${label}: LIVE ${entry.tool} ${entry.args.join(" ")} (refused by the shim)`);
    }
    if (JSON.stringify(cargo) !== JSON.stringify([...expect.cargo].sort())) {
      failures.push(`${label}: cargo publishes ${JSON.stringify(cargo)}, expected ${JSON.stringify(expect.cargo)}`);
    }
    if (JSON.stringify(npm) !== JSON.stringify([...expect.npm].sort())) {
      failures.push(`${label}: npm publishes ${JSON.stringify(npm)}, expected ${JSON.stringify(expect.npm)}`);
    }
    if (result.status !== 0 && !expect.allowFailure) {
      failures.push(`${label}: nx exited ${result.status}\n${result.out.slice(-3000)}`);
    }
  };

  // S1: a cargo publish orders cargo publishes only — core and the
  // JS-backed engine_js (named engine-binding via package.json nx.name, F4)
  // — and never the JS packages' npm publishes, all dry (params forwarded).
  scenario("S1 cli:nx-release-publish --dryRun", ["run", "cli:nx-release-publish", "--dryRun"], {
    cargo: ["cli", "core", "engine_js"],
    npm: [],
  });

  // S2: an npm publish root (owned by @nx/js). Nx follows its
  // `^nx-release-publish` into @pub/util (npm) and core (cargo, via the
  // cargo edge) without forwarding --dryRun. nxrust's dry-run interlock must
  // keep core's cargo publish dry. @pub/util's non-dry npm task is @nx/js's
  // own behaviour: it fails at `npm view` against the unroutable registry
  // before any publish, so the run exits non-zero and nothing is published.
  scenario(
    "S2 engine-binding:nx-release-publish --dryRun (npm root)",
    ["run", "engine-binding:nx-release-publish", "--dryRun"],
    { cargo: ["core"], npm: [], allowFailure: true },
  );

  // S3: NX_DRY_RUN=true, as `nx release publish --dry-run` sets it for every
  // executor, with no --dryRun flag at all: the interlock alone keeps every
  // cargo publish dry.
  scenario("S3 NX_DRY_RUN=true cli:nx-release-publish", ["run", "cli:nx-release-publish"], {
    cargo: ["cli", "core", "engine_js"],
    npm: [],
    env: { NX_DRY_RUN: "true" },
  });

  // S4: every publish task in the workspace (cargo and npm) as one dry run.
  scenario(
    "S4 run-many nx-release-publish,cargo-release-publish --dryRun",
    ["run-many", "-t", "nx-release-publish", "cargo-release-publish", "--dryRun"],
    { cargo: ["cli", "core", "engine_js"], npm: ["crates/engine-js", "packages/util"] },
  );

  if (failures.length > 0) {
    throw new Error(`publish-dry-run failures:\n- ${failures.join("\n- ")}`);
  }
  console.log(`publish-dry-run: PASS (Nx ${nxVersion}, node ${process.version})`);
} catch (error) {
  console.error(String(error.message ?? error));
  console.error(`publish-dry-run: workspace kept for inspection at ${workRoot}`);
  process.exitCode = 1;
} finally {
  if (process.exitCode !== 1 && !process.env.NXRUST_PUBLISH_KEEP) {
    rmSync(workRoot, { recursive: true, force: true });
  }
}
