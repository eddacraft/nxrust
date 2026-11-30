import {
  createNodesFromFiles,
  logger,
  normalizePath,
  type CreateDependencies,
  type CreateDependenciesContext,
  DependencyType,
  type NxJsonConfiguration,
  type ProjectConfiguration,
  type ProjectGraphExternalNode,
  type RawProjectGraphDependency,
  type TargetDependencyConfig,
} from "@nx/devkit";
import { statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { CargoMetadata, CargoPackage } from "./models/cargo-metadata";
import { cargoMetadata, isExternal } from "./utils/cargo";
import { resolveToolchain, validateChannelLiteral } from "./utils/rust-toolchain";
import {
  createJsPackageDetector,
  readJsProjectName,
  type JsPackageDetector,
} from "./utils/js-package";
import { isNxRustTarget } from "./utils/rust-project";
import { resolveEnvTargetDirRoot } from "./utils/target-dir";
import {
  buildTargetConfig,
  checkTargetConfig,
  clippyTargetConfig,
  fmtCheckTargetConfig,
  fmtTargetConfig,
  runTargetConfig,
  testTargetConfig,
} from "./utils/target-configs";

/**
 * Glob that matches any Cargo.toml in the workspace. Nx invokes
 * `createNodes` with every matching file — the glob is just the filter.
 */
const CARGO_GLOB = "**/Cargo.toml";

interface GraphComputation {
  projects: Record<string, ProjectConfiguration>;
  externalNodes: Record<string, ProjectGraphExternalNode>;
  /** Cached cargo metadata so `createDependencies` reuses it. */
  metadata: CargoMetadata | null;
}

interface NxRustPluginOptions {
  narrowBuildOutputs?: boolean;
}

/**
 * Cache `cargo metadata` per workspace root — Nx calls `createNodes` once per
 * matched Cargo.toml, and would otherwise spawn cargo N times per graph
 * recompute.
 *
 * The cache key is a fingerprint over every manifest that affects the result:
 * `Cargo.lock`, the root `Cargo.toml`, and each workspace member's
 * `Cargo.toml` known from the prior metadata snapshot. Lockfile mtime alone
 * is not sufficient — manifest edits (member adds, target/feature changes,
 * package renames) can shift the graph without touching the lockfile, and
 * fresh workspaces have no lockfile at all. Under the Nx daemon a stale cache
 * survives across invocations, so missing those signals corrupts
 * `nx affected`.
 */
const metadataCache = new Map<string, { fingerprint: string; result: GraphComputation }>();

function metadataCacheKey(workspaceRoot: string, options: NxRustPluginOptions): string {
  // `CARGO_TARGET_DIR` feeds the inferred build outputs (D-C7), so a change to
  // it must invalidate the in-process graph cache — otherwise a relocated dir
  // would inherit outputs computed for the previous location under the daemon.
  return (
    `${workspaceRoot}|narrowBuildOutputs:${options.narrowBuildOutputs !== false}` +
    `|targetDir:${process.env.CARGO_TARGET_DIR ?? ""}`
  );
}

function fileFingerprint(path: string): string {
  try {
    return `${path}:${statSync(path).mtimeMs}`;
  } catch {
    return `${path}:missing`;
  }
}

function workspaceFingerprint(workspaceRoot: string, knownManifests: readonly string[]): string {
  // Which crate roots are JS-backed changes the inferred target names
  // (D-WN5), so it must invalidate the cache too — e.g. `napi new` adding a
  // package.json, or a crate joining the pnpm workspaces. Recorded as a set
  // of roots rather than file mtimes so unrelated package.json edits don't
  // re-spawn `cargo metadata`.
  const isJsPackage = createJsPackageDetector(workspaceRoot);
  // The JS project name feeds publish ordering (D-WN6), so a rename counts too.
  const jsBacked = knownManifests
    .map((manifest) => normalizePath(relative(workspaceRoot, dirname(manifest))) || ".")
    .filter((root) => isJsPackage(root))
    .map((root) => `${root}=${readJsProjectName(workspaceRoot, root) ?? ""}`)
    .sort();
  const parts = [
    `jsBacked:${jsBacked.join(",")}`,
    fileFingerprint(join(workspaceRoot, "Cargo.lock")),
    fileFingerprint(join(workspaceRoot, "Cargo.toml")),
    fileFingerprint(join(workspaceRoot, "rust-toolchain.toml")),
    fileFingerprint(join(workspaceRoot, "rust-toolchain")),
  ];
  for (const manifest of knownManifests) {
    parts.push(fileFingerprint(manifest));
    for (const dir of toolchainSearchDirs(dirname(manifest), workspaceRoot)) {
      parts.push(fileFingerprint(join(dir, "rust-toolchain.toml")));
      parts.push(fileFingerprint(join(dir, "rust-toolchain")));
    }
  }
  return parts.join("|");
}

function toolchainSearchDirs(projectRoot: string, workspaceRoot: string): string[] {
  const dirs: string[] = [];
  let dir = projectRoot;

  while (true) {
    dirs.push(dir);
    if (dir === workspaceRoot) break;

    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return dirs;
}

function workspaceManifests(metadata: CargoMetadata | null, workspaceRoot: string): string[] {
  if (!metadata) return [];
  return metadata.packages.filter((p) => !isExternal(p, workspaceRoot)).map((p) => p.manifest_path);
}

function computeCached(
  workspaceRoot: string,
  requestedConfigFiles: readonly string[] = [],
  options: NxRustPluginOptions = {},
): GraphComputation {
  const cacheKey = metadataCacheKey(workspaceRoot, options);
  const cached = metadataCache.get(cacheKey);
  const knownManifests = cached ? workspaceManifests(cached.result.metadata, workspaceRoot) : [];
  const current = workspaceFingerprint(workspaceRoot, knownManifests);
  if (
    cached &&
    cached.fingerprint === current &&
    requestedConfigFiles.every((path) => pickProjectForConfigFile(cached.result.projects, path))
  ) {
    return cached.result;
  }

  const result = computeGraph(workspaceRoot, options);
  // Re-fingerprint with the freshly discovered manifests so subsequent
  // calls invalidate when *any* of them changes.
  const nextFingerprint = workspaceFingerprint(
    workspaceRoot,
    workspaceManifests(result.metadata, workspaceRoot),
  );
  metadataCache.set(cacheKey, {
    fingerprint: nextFingerprint,
    result,
  });
  return result;
}

/**
 * Structural `createNodes` tuple types, declared here rather than imported so
 * the published `.d.ts` type-checks against every supported `@nx/devkit`:
 * Nx 22 only exports the `...V2` names, Nx 24 deprecates them in favour of
 * `CreateNodes` / `CreateNodesContext` / `CreateNodesResultArray`. These use
 * only types every supported major exports, and are assignable to both.
 */
export interface NxRustCreateNodesContext {
  readonly nxJsonConfiguration: NxJsonConfiguration;
  readonly workspaceRoot: string;
}
export type NxRustCreateNodesResult = Array<
  readonly [
    configFileSource: string,
    result: {
      projects?: Record<string, Partial<ProjectConfiguration> & { root?: string }>;
      externalNodes?: Record<string, ProjectGraphExternalNode>;
    },
  ]
>;
export type NxRustCreateNodes = readonly [
  projectFilePattern: string,
  createNodesFunction: (
    projectConfigurationFiles: readonly string[],
    options: unknown,
    context: NxRustCreateNodesContext,
  ) => Promise<NxRustCreateNodesResult>,
];

/**
 * Project-graph plugin: for every Cargo.toml in the workspace, materialise a
 * project with cargo-backed targets (build/check/clippy/fmt/test, plus `run`
 * for binary crates). Dependencies between workspace members and external
 * registry/git crates are published via `createDependencies`.
 *
 * `inferProjectConfig` sets `name: pkg.name`, but the final Nx name can differ
 * (a JS package sharing the root, or a project.json rename). `createDependencies`
 * maps cargo packages back to Nx projects through the `package` option every
 * inferred target pins, so edges survive the rename.
 */
export const createNodes: NxRustCreateNodes = [
  CARGO_GLOB,
  async (configFilePaths, options, context) => {
    const pluginOptions = options as NxRustPluginOptions | undefined;
    const computed = computeCached(context.workspaceRoot, configFilePaths, pluginOptions ?? {});
    // `externalNodes` is a single graph-wide payload — attaching the same map
    // to every file result works (Nx dedupes by key) but wastes IPC. Emit it
    // with the first file we actually produce and blank on the rest.
    let externalsEmitted = false;

    return createNodesFromFiles(
      async (configFile) => {
        const projects = pickProjectForConfigFile(computed.projects, configFile);
        if (!projects) {
          return { projects: {}, externalNodes: {} };
        }
        const externalNodes = externalsEmitted ? {} : computed.externalNodes;
        externalsEmitted = true;
        return { projects, externalNodes };
      },
      configFilePaths,
      options,
      context,
    ) as Promise<NxRustCreateNodesResult>;
  },
];

/**
 * Nx 22 resolves `createNodesV2` before `createNodes`; Nx 23+ resolves the
 * canonical `createNodes` name and only falls back to `createNodesV2`. Both
 * names point at the same batched implementation, so every supported Nx major
 * (22, 23, 24) loads the plugin identically. Drop the alias when Nx 22 leaves
 * the support range.
 */
export const createNodesV2 = createNodes;

export const createDependencies: CreateDependencies = (_opts, ctx: CreateDependenciesContext) => {
  const { projects, externalNodes, workspaceRoot } = ctx;
  const { metadata } = computeCached(workspaceRoot, [], _opts as NxRustPluginOptions);
  if (!metadata) return [];

  const out: RawProjectGraphDependency[] = [];
  const projectForPackage = nxProjectsByCargoPackage(projects);

  for (const pkg of metadata.packages) {
    // Skip registry/git/out-of-tree packages so a transitive crate that
    // happens to share a workspace member's name cannot inject false edges
    // into the workspace project's dependency list.
    if (isExternal(pkg, workspaceRoot)) continue;
    const source = projectForPackage(pkg.name);
    if (!source) continue;

    for (const dep of pkg.dependencies) {
      // Dev deps shouldn't retrigger rebuilds of downstream projects.
      if (dep.kind === "dev") continue;

      const target = projectForPackage(dep.name);
      if (target) {
        out.push(makeDependency(pkg, source, target, workspaceRoot));
        continue;
      }
      const externalName = `cargo:${dep.name}`;
      if (externalNodes?.[externalName]) {
        out.push(makeDependency(pkg, source, externalName, workspaceRoot));
      }
    }
  }

  return out;
};

function computeGraph(workspaceRoot: string, options: NxRustPluginOptions): GraphComputation {
  const metadata = cargoMetadata(workspaceRoot);
  if (!metadata) {
    return { projects: {}, externalNodes: {}, metadata: null };
  }

  const projects: Record<string, ProjectConfiguration> = {};
  const externalNodes: Record<string, ProjectGraphExternalNode> = {};
  const isJsPackage = createJsPackageDetector(workspaceRoot);

  const versionByPackage = indexVersions(metadata);

  for (const pkg of metadata.packages) {
    if (isExternal(pkg, workspaceRoot)) continue;

    const root = normalizePath(dirname(relative(workspaceRoot, pkg.manifest_path)));
    projects[root] = inferProjectConfig(pkg, root, workspaceRoot, options, isJsPackage);

    // Only create external nodes for DIRECT deps of workspace members. If we
    // scanned every package's deps, transitive registry crates would show up
    // as graph nodes the workspace doesn't actually depend on.
    for (const dep of pkg.dependencies) {
      if (dep.kind === "dev") continue;
      if (!isExternal(dep, workspaceRoot)) continue;
      const name = `cargo:${dep.name}`;
      if (externalNodes[name]) continue;
      externalNodes[name] = {
        type: "cargo" as ProjectGraphExternalNode["type"],
        name: name as ProjectGraphExternalNode["name"],
        data: {
          packageName: dep.name,
          version: versionByPackage.get(dep.name) ?? dep.req ?? "0.0.0",
        },
      };
    }
  }

  return { projects, externalNodes, metadata };
}

/**
 * Build a default project configuration from a cargo package. We infer
 * library vs. application from the crate's targets — a package with any
 * `bin` target is treated as an application and gets a `run` target wired
 * up. Consumers can still override everything via project.json.
 */
function inferProjectConfig(
  pkg: CargoPackage,
  root: string,
  workspaceRoot: string,
  pluginOptions: NxRustPluginOptions,
  isJsPackage: JsPackageDetector,
): ProjectConfiguration {
  const hasBin = pkg.targets.some((t) => t.kind.includes("bin"));
  const isPrivate = pkg.publish?.length === 0;

  // Pin the cargo package name on every target. When another Nx plugin (e.g.
  // `@nx/js` for napi-rs bindings) claims the project name from package.json,
  // Nx renames the inferred project to the JS package name and the cargo
  // executor would otherwise feed that scoped/prerelease string to
  // `cargo -p`, which cargo rejects.
  const pkgOpts = { package: pkg.name };
  const buildOutputs = buildOutputsForPackage(pkg);
  // A `CARGO_TARGET_DIR` relocation moves the artefact root for every crate;
  // narrow outputs follow it instead of falling back to a safe cache miss
  // (D-C7). A per-target `--target-dir` option still wins over this in
  // `target-configs.ts`.
  const envTargetDirRoot = resolveEnvTargetDirRoot(workspaceRoot);
  if (envTargetDirRoot) buildOutputs.targetDirRoot = envTargetDirRoot;
  if (pluginOptions.narrowBuildOutputs === false) {
    buildOutputs.narrowBuildOutputs = false;
  }
  // File-walk resolution happens once per crate; metadata toolchain overrides
  // (D-TC2 steps 3-4) are validated literals layered on top per target, so no
  // extra filesystem walks are needed.
  const baseToolchain = resolveToolchain({
    projectRoot: join(workspaceRoot, root),
    workspaceRoot,
  }).channel;

  const inferredNames = [
    "build",
    "check",
    "clippy",
    "fmt",
    "fmt-check",
    "test",
    ...(hasBin ? ["run"] : []),
    ...(isPrivate ? [] : ["nx-release-publish"]),
  ];
  const overrides = inferTargetOverrides(pkg, inferredNames);
  const packageToolchain = packageLevelToolchain(pkg);

  // Merged executor options for one inferred target: sanitised metadata
  // defaults first, the package pin last so it can never be overridden
  // (D-T3). An explicitly overridden toolchain (target > package, D-TC2)
  // lands in the options so the executor invokes `cargo +<channel>`; the
  // file-walk channel does not — rustup applies it natively at run time.
  function optsFor(name: string): Record<string, unknown> {
    const table = { ...(overrides[name] ?? {}) };
    const effective = (table.toolchain as string | undefined) ?? packageToolchain;
    if (effective !== undefined) table.toolchain = effective;
    return { ...table, ...pkgOpts };
  }

  // Cache inputs for one inferred target. The overridden channel must also
  // drive the `rustup run <channel> rustc -Vv` runtime input — hashing the
  // default toolchain's version while running another channel would let
  // toolchain updates slip past the cache key (D-TC3).
  function cacheFor(name: string): { resolvedToolchain: string } {
    const effective = (overrides[name]?.toolchain as string | undefined) ?? packageToolchain;
    return { resolvedToolchain: effective ?? baseToolchain };
  }

  // A crate whose root is also a JS package Nx infers (napi-rs / wasm-pack
  // layout, see `createJsPackageDetector`): Nx merges both into one project, and the JS
  // tooling owns `build`, `test` and `lint` there. Emitting the cargo
  // executors under those names would clobber the JS targets whenever nxrust
  // sits after the JS plugins in nx.json (WN-003 / D-WN5), so the contested
  // targets move to `cargo-*` names and the `lint` alias is dropped (`clippy`
  // stays). Metadata target tables stay keyed by the canonical names.
  const jsBacked = isJsPackage(root);
  const contested = (name: "build" | "test") => (jsBacked ? `cargo-${name}` : name);

  const targets: ProjectConfiguration["targets"] = {
    [contested("build")]: buildTargetConfig(optsFor("build"), cacheFor("build"), buildOutputs),
    check: checkTargetConfig(optsFor("check"), cacheFor("check")),
    clippy: clippyTargetConfig(optsFor("clippy"), cacheFor("clippy")),
    // `lint` is an exact alias of `clippy` (D-T4) so ecosystem-wide
    // invocations like `nx run-many -t lint` include Rust crates alongside
    // JS projects. `clippy` stays the canonical name; its metadata table
    // drives both targets so the alias never diverges.
    ...(jsBacked ? {} : { lint: clippyTargetConfig(optsFor("clippy"), cacheFor("clippy")) }),
    // `fmt` rewrites files (uncached); `fmt-check` is the lint mode that
    // caches safely because its output is just an exit status.
    fmt: fmtTargetConfig(optsFor("fmt")),
    "fmt-check": fmtCheckTargetConfig(optsFor("fmt-check"), cacheFor("fmt-check")),
    [contested("test")]: testTargetConfig(optsFor("test"), cacheFor("test")),
  };

  if (hasBin) {
    targets.run = runTargetConfig(optsFor("run"));
  }

  if (!isPrivate) {
    // `nx release publish` runs `nx-release-publish`, and a project can hold
    // only one. On a JS-backed crate the JS package owns it (npm publish is
    // the deliverable); claiming it would either be silently overwritten by
    // `@nx/js` (public package) or, when the JS package is private, make
    // `nx release publish` push the binding crate to crates.io unasked. So
    // the cargo publish moves to `cargo-release-publish`: explicit, and the
    // same whichever plugin order nx.json uses (D-WN6).
    targets[jsBacked ? "cargo-release-publish" : "nx-release-publish"] = {
      dependsOn: cargoPublishDependsOn(pkg, workspaceRoot, isJsPackage),
      executor: "@eddacraft/nxrust:release-publish",
      options: optsFor("nx-release-publish"),
    };
  }

  const tags = inferTags(pkg);

  return {
    root,
    name: pkg.name,
    projectType: hasBin ? "application" : "library",
    sourceRoot: `${root}/src`,
    // Only attach `tags` when the crate actually declares them, so crates
    // without the metadata key keep emitting an untagged config and Nx's
    // project.json merge is untouched.
    ...(tags ? { tags } : {}),
    // Record the backing relationship so later tooling (`list`, seam and
    // affected work) can reason about it without re-probing the filesystem.
    ...(jsBacked ? { metadata: { nxrust: { cargoPackage: pkg.name, backsJsPackage: true } } } : {}),
    targets,
  };
}

/**
 * The `[package.metadata.nxrust]` table, as surfaced by `cargo metadata`
 * (Cargo serialises `[package.metadata]` straight into the package JSON).
 * Reading it from the metadata we already have keeps `cargo metadata` the
 * single authoritative source (D-G1) — no second TOML read of the manifest.
 */
function nxrustMetadata(pkg: CargoPackage): Record<string, unknown> | undefined {
  const metadata = pkg.metadata;
  // `typeof [] === 'object'`, so arrays must be excluded explicitly — a TOML
  // `metadata = [...]` or `nxrust = [...]` must not be treated as a table.
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return undefined;
  }
  const nxrust = (metadata as Record<string, unknown>).nxrust;
  if (!nxrust || typeof nxrust !== "object" || Array.isArray(nxrust)) {
    return undefined;
  }
  return nxrust as Record<string, unknown>;
}

/**
 * Lift `package.metadata.nxrust.tags` into the inferred project's Nx tags so a
 * pure-Cargo crate acquires tags with no `project.json` (GRAPH-001, D-G4). Nx
 * then merges these with any `project.json` tags via its own
 * `mergeProjectConfigurations` (which unions and de-duplicates across sources)
 * — that cross-source merge is Nx's behaviour, not this plugin's, and is
 * covered by the e2e rather than these unit tests.
 *
 * A malformed `tags` value (not an array of strings) warns and is ignored
 * rather than throwing — one bad manifest must not break graph construction
 * for the whole workspace. Unknown sibling keys (e.g. `project`,
 * `test-runner`) are left untouched here; warning on them is deferred to the
 * 14-diagnostics work, which owns the diagnostic channel and the finalised
 * known-key set defined by modules 03/05.
 */
function inferTags(pkg: CargoPackage): string[] | undefined {
  const nxrust = nxrustMetadata(pkg);
  if (!nxrust || !("tags" in nxrust)) return undefined;

  const tags = nxrust.tags;
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string")) {
    logger.warn(
      `[nxrust] ${pkg.name}: ignoring \`package.metadata.nxrust.tags\` — ` +
        `expected an array of strings.`,
    );
    return undefined;
  }

  const unique = [...new Set(tags as string[])];
  return unique.length > 0 ? unique : undefined;
}

/**
 * Read and sanitise `package.metadata.nxrust.targets.<name>` tables into
 * per-target executor option defaults (TARGETS-002). Inherits GRAPH-001's
 * resilience contract: malformed shapes warn and are ignored — one bad
 * manifest never breaks graph construction for the whole workspace.
 *
 * Sanitisation rules:
 * - A target name that is not inferred for this crate (typo, or `run` on a
 *   library crate) warns and is skipped.
 * - `lint` warns and is skipped: it mirrors `clippy` (D-T4), so the `clippy`
 *   table drives both and the alias can never diverge.
 * - `package` is stripped everywhere: the cargo package pin is a contract
 *   (D-T3), not a default.
 * - `check` is stripped from `fmt-check`: the target is cacheable, and a
 *   `check = false` would turn it into a file-mutating cached target.
 * - A non-string `toolchain` or one that fails channel-literal validation
 *   warns and is stripped (the cache key would otherwise embed an unusable
 *   `rustup run` invocation).
 */
function inferTargetOverrides(
  pkg: CargoPackage,
  inferredNames: readonly string[],
): Record<string, Record<string, unknown>> {
  const nxrust = nxrustMetadata(pkg);
  const targets = nxrust?.targets;
  if (targets === undefined) return {};
  if (!targets || typeof targets !== "object" || Array.isArray(targets)) {
    logger.warn(
      `[nxrust] ${pkg.name}: ignoring \`package.metadata.nxrust.targets\` — ` +
        `expected a table of per-target option tables.`,
    );
    return {};
  }

  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, value] of Object.entries(targets)) {
    if (name === "lint") {
      logger.warn(
        `[nxrust] ${pkg.name}: ignoring \`package.metadata.nxrust.targets.lint\` — ` +
          `\`lint\` mirrors \`clippy\`; customise \`targets.clippy\` instead.`,
      );
      continue;
    }
    if (!inferredNames.includes(name)) {
      logger.warn(
        `[nxrust] ${pkg.name}: ignoring \`package.metadata.nxrust.targets.${name}\` — ` +
          `no inferred target with that name on this crate.`,
      );
      continue;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      logger.warn(
        `[nxrust] ${pkg.name}: ignoring \`package.metadata.nxrust.targets.${name}\` — ` +
          `expected a table of option defaults.`,
      );
      continue;
    }

    const table = { ...(value as Record<string, unknown>) };
    if ("package" in table) {
      logger.warn(
        `[nxrust] ${pkg.name}: ignoring \`package\` in ` +
          `\`package.metadata.nxrust.targets.${name}\` — the cargo package ` +
          `name is pinned and cannot be overridden.`,
      );
      delete table.package;
    }
    if (name === "fmt-check" && "check" in table) {
      logger.warn(
        `[nxrust] ${pkg.name}: ignoring \`check\` in ` +
          `\`package.metadata.nxrust.targets.fmt-check\` — the target is ` +
          `cacheable and must not mutate files.`,
      );
      delete table.check;
    }
    if ("toolchain" in table && !validToolchainOverride(pkg, table.toolchain, `targets.${name}`)) {
      delete table.toolchain;
    }
    out[name] = table;
  }
  return out;
}

/** `package.metadata.nxrust.toolchain` — D-TC2 step 4 — if present and valid. */
function packageLevelToolchain(pkg: CargoPackage): string | undefined {
  const nxrust = nxrustMetadata(pkg);
  if (!nxrust || !("toolchain" in nxrust)) return undefined;
  return validToolchainOverride(pkg, nxrust.toolchain, "toolchain")
    ? (nxrust.toolchain as string)
    : undefined;
}

function validToolchainOverride(pkg: CargoPackage, value: unknown, key: string): value is string {
  if (typeof value !== "string") {
    logger.warn(
      `[nxrust] ${pkg.name}: ignoring \`package.metadata.nxrust.${key}\` ` +
        `toolchain — expected a string channel literal.`,
    );
    return false;
  }
  try {
    validateChannelLiteral(value, `package.metadata.nxrust.${key}`);
    return true;
  } catch (error) {
    logger.warn(
      `[nxrust] ${pkg.name}: ignoring \`package.metadata.nxrust.${key}\` ` +
        `toolchain — ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

// Cargo target `kind` values that denote a library artefact (as opposed to
// `bin`, `example`, `test`, `bench`, `custom-build`). Used to decide whether a
// crate's library output can be expressed as a narrow per-rlib path.
const LIBRARY_KINDS = ["lib", "rlib", "dylib", "cdylib", "staticlib", "proc-macro"];

function buildOutputsForPackage(pkg: CargoPackage): {
  binaries?: string[];
  libraries?: string[];
  narrowBuildOutputs?: boolean;
  targetDirRoot?: string;
} {
  // Only genuine library targets gate the narrowing. `cargo metadata` also
  // reports build scripts (`custom-build`), examples, integration tests, and
  // benchmarks as targets whose `kind` lacks `bin` but whose `crate_types` is
  // `["bin"]` — matching those here would wrongly drop any crate with a
  // build.rs / examples / tests / benches back to wide outputs. We fall back
  // to wide outputs only when a library target emits something `cargo build`
  // places at a path the per-rlib rule cannot express (cdylib, staticlib,
  // proc-macro, dylib).
  const unsupportedLibrary = pkg.targets.some(
    (target) =>
      target.kind.some((kind) => LIBRARY_KINDS.includes(kind)) &&
      target.crate_types.some((crateType) => !["lib", "rlib"].includes(crateType)),
  );
  if (unsupportedLibrary) return { narrowBuildOutputs: false };

  const binaries = pkg.targets
    .filter((target) => target.kind.includes("bin"))
    .map((target) => target.name);
  const libraries = pkg.targets
    .filter((target) => target.kind.includes("lib"))
    .map((target) => target.name);

  return { binaries, libraries };
}

function pickProjectForConfigFile(
  projects: Record<string, ProjectConfiguration>,
  configFile: string,
): Record<string, ProjectConfiguration> | null {
  const dir = normalizePath(dirname(configFile));
  const match = projects[dir];
  return match ? { [dir]: match } : null;
}

function indexVersions(metadata: CargoMetadata): Map<string, string> {
  const out = new Map<string, string>();
  for (const pkg of metadata.packages) {
    if (!out.has(pkg.name)) out.set(pkg.name, pkg.version);
  }
  return out;
}

/**
 * `dependsOn` for a crate's cargo publish target (`nx-release-publish`, or
 * `cargo-release-publish` on a JS-backed crate, D-WN6). Cargo needs every
 * in-workspace normal/build dependency on the registry first, and only cargo
 * publishes may be pulled in — never a JS package's npm publish. So the
 * entries name exactly the cargo dependencies, never `dependencies: true`:
 * a JS-backed project's Nx dependencies also include its package.json
 * workspace deps, whose `nx-release-publish` is an npm publish.
 *
 * - plain upstream crates → their `nx-release-publish` (cargo publish), by
 *   cargo package name (Nx substitutes project.json renames in `projects`);
 * - JS-backed upstream crates → their `cargo-release-publish`, by the Nx
 *   project name of the merged JS project (`readJsProjectName`).
 *
 * Every entry forwards CLI params (`params: "forward"`) so `--dryRun`,
 * `--registry` etc. reach the dependency publishes: a dry run must never
 * trigger a live publish of an upstream crate that is not itself part of the
 * initial `nx release publish` task set. (A `package` override cannot leak
 * this way: the executor rejects one that differs from the pinned crate.)
 */
function cargoPublishDependsOn(
  pkg: CargoPackage,
  workspaceRoot: string,
  isJsPackage: JsPackageDetector,
): TargetDependencyConfig[] {
  const plainUpstream = new Set<string>();
  const jsBackedUpstream = new Set<string>();
  for (const dep of pkg.dependencies) {
    if (dep.kind === "dev" || !dep.path || isExternal(dep, workspaceRoot)) continue;
    const depRoot = normalizePath(relative(workspaceRoot, dep.path)) || ".";
    if (!isJsPackage(depRoot)) {
      plainUpstream.add(dep.name);
      continue;
    }
    const nxName = readJsProjectName(workspaceRoot, depRoot);
    if (nxName) {
      jsBackedUpstream.add(nxName);
    } else {
      // Can't name it: leave it out rather than guess. `cargo publish` then
      // fails loudly if that crate is not on the registry yet.
      logger.warn(
        `nxrust:publish-order-unresolved: cannot resolve the Nx project for JS-backed crate ` +
          `\`${dep.name}\` (${depRoot}); publish it with its cargo-release-publish target first.`,
      );
    }
  }

  const entries: TargetDependencyConfig[] = [];
  if (plainUpstream.size > 0) {
    entries.push({
      target: "nx-release-publish",
      projects: [...plainUpstream].sort(),
      params: "forward",
    });
  }
  if (jsBackedUpstream.size > 0) {
    entries.push({
      target: "cargo-release-publish",
      projects: [...jsBackedUpstream].sort(),
      params: "forward",
    });
  }
  return entries;
}

/**
 * Resolve a cargo package name to its Nx project name. Nx re-keys projects by
 * `name` after `createNodes` emits them keyed by root, and the name can differ
 * from the cargo package when another plugin claims it (a napi-rs binding's JS
 * package name, D-WN5) or a project.json renames it. Every inferred nxrust
 * target pins `options.package`, so that pin maps back; a project literally
 * named after the package is the fallback.
 */
function nxProjectsByCargoPackage(
  projects: Record<string, ProjectConfiguration>,
): (cargoPackage: string) => string | undefined {
  const byPackage = new Map<string, string>();
  for (const [name, config] of Object.entries(projects)) {
    for (const target of Object.values(config.targets ?? {})) {
      const pinned = (target?.options as { package?: unknown } | undefined)?.package;
      if (isNxRustTarget(target) && typeof pinned === "string" && !byPackage.has(pinned)) {
        byPackage.set(pinned, name);
      }
    }
  }
  return (cargoPackage) =>
    byPackage.get(cargoPackage) ?? (projects[cargoPackage] ? cargoPackage : undefined);
}

function makeDependency(
  pkg: CargoPackage,
  sourceProject: string,
  targetName: string,
  workspaceRoot: string,
): RawProjectGraphDependency {
  const normalizedRoot = normalizePath(workspaceRoot);
  const manifest = normalizePath(pkg.manifest_path);
  const sourceFile = manifest.startsWith(`${normalizedRoot}/`)
    ? manifest.slice(normalizedRoot.length + 1)
    : manifest;
  return {
    type: DependencyType.static,
    source: sourceProject,
    target: targetName,
    sourceFile,
  };
}

/** Exposed for tests to reset the module-level metadata cache. */
export function __resetGraphCacheForTests(): void {
  metadataCache.clear();
}
