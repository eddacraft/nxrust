# Changelog

## Unreleased

- **Nx 23 and Nx 24 support.** The `@nx/devkit` peer range widens from
  `^22.6.5` to `^22.6.5 || ^23.0.0 || ^24.0.0` (`nx` is now a declared peer
  with the same range), and nxrust is now developed
  and tested against Nx 24.1.0 (the current stable major; 23 and 22 are in
  Nx LTS). The plugin exports the canonical `createNodes` hook that Nx 23+
  resolves, keeping `createNodesV2` as an alias of the same implementation for
  Nx 22, so every supported major infers the identical graph. The
  `DependencyType` import moves from the internal `nx/src/config/project-graph`
  path to the public `@nx/devkit` export. CI now proves the e2e smoke on Nx
  22.7.12, 23.3.3 and 24.1.0, plus a freshly generated `create-nx-workspace`
  Nx 24 workspace (`pnpm e2e:generated`). Widened peer range → **minor** bump
  (D-008).
- `engines.node` narrows from `>=20.0.0` to `^20.19.0 || >=22.12.0`, the union
  of Nx's official Node matrix rows for the supported majors (Nx 22:
  `^20.19.0`, `^22.12.0`, 24, 26; Nx 23: `^22.12.0`, 24, 26; Nx's matrix has no
  24.x row yet). Node 20.0–20.18 was never usable with a supported Nx release.
  New CI `node-floor` jobs run the e2e smoke on Node 20.19.0 (Nx 22.7.12) and
  Node 22.12.0 (Nx 22.7.12, 23.3.3, 24.1.0).
- The published `createNodes` / `createNodesV2` declarations are now
  structural types instead of `@nx/devkit`'s `CreateNodes`, which Nx 22 does
  not export (TypeScript consumers on Nx 22 would have seen the export
  degrade to `any`). The e2e smoke type-checks the declarations against each
  tested `@nx/devkit`.
- `init` (and therefore `nx add @eddacraft/nxrust`) now registers
  `@eddacraft/nxrust` in `nx.json#plugins`. Previously it only wrote the
  named inputs, so a fresh `nx add` left a workspace with no inferred Rust
  projects until the plugin entry was added by hand. Existing string or
  `{ plugin, options }` registrations are left untouched; pass
  `--addPlugin=false`, set `NX_ADD_PLUGINS=false`, or have
  `useInferencePlugins: false` in nx.json to opt out.
- New `@eddacraft/nxrust:list` generator (aliases `ls`, `crates`) — a
  read-only listing of the inferred Rust crates: Nx project name and cargo
  package name (they differ when another plugin renames a napi-rs binding),
  binary/library kind, tags, nxrust targets, publishability, and crate-level
  dependencies split into workspace crates, external cargo crates and other
  graph dependencies. Pass a project or cargo package name to scope it, or
  `--json` for structured output. Reads the project graph nxrust already inferred; makes no edits.
  New generator → **minor** bump (D-008). Anvil's #5 upstream ask (LIST-001).
- "Why is this crate affected?" is answered by Nx's native
  `nx affected --explain` (Nx 23+), whose reasons are Cargo-accurate because
  nxrust declares its affected inputs explicitly. New recipe:
  `docs/recipes/explain-affected.md` (AFFECTED-001, Anvil's #4 ask).
- **Fix: crates that back a JS package no longer hijack its `build` / `test` /
  `lint` targets** (WN-003, Anvil's #6 ask). When a crate root also holds a
  `package.json` that Nx infers as a JS project (in the package-manager
  workspaces, next to a `project.json`, or `NX_INFER_ALL_PACKAGE_JSONS`) —
  the napi-rs / wasm-pack layout — Nx merges both into one project; with nxrust ordered after the JS plugins in `nx.json`, `nx test
  <binding>` ran `cargo test` instead of the package's own test. nxrust now
  emits `cargo-build` / `cargo-test` there, drops the `lint` alias, and tags
  the project `metadata.nxrust.backsJsPackage`, which `list` reports. The
  workspace-root crate and crates with a stray `package.json` are unaffected.
  The JS package also keeps `nx-release-publish`: a publishable JS-backed
  crate's `cargo publish` moves to an explicit `cargo-release-publish` target.
  Before, the outcome depended on plugin order and package privacy — a public
  JS package silently dropped the cargo publish, and a private one made
  `nx release publish` push the binding crate to crates.io (D-WN6).
- **Fix: a dry run can no longer publish anything, and cargo publishes never
  pull in an npm publish.** `nx-release-publish` / `cargo-release-publish` now
  depend on the cargo publish of exactly their in-workspace cargo dependencies
  (named by cargo package; Nx resolves renames, including `package.json#nx.name`)
  and forward CLI params to them. The release-publish executor also treats the
  whole run as a dry run when `NX_DRY_RUN=true` or any task in it was asked
  for `--dryRun`, which covers publish tasks reached through targets nxrust
  doesn't own (e.g. `@nx/js`'s npm publish following `^nx-release-publish`
  into a crate), and rejects a `package` override that differs from the crate
  pinned in the target or its active configuration. Previously
  `nx run <crate>:nx-release-publish --dryRun` ran its dependency publishes
  live (since 0.1) and could schedule an npm publish of a JS-backed
  dependency. Verified with real Nx publish tasks against recording
  cargo/npm/pnpm shims and a local registry stub on Nx 22, 23 and 24
  (`pnpm e2e:publish`). `dependsOn` of the publish targets changes shape →
  **minor** bump (D-008). **Scope of the guarantee:** nxrust's cargo publishes
  only. `nx run <js-package>:nx-release-publish --dryRun` still publishes that
  package's npm dependencies for real — `@nx/js` doesn't forward `--dryRun` —
  so dry-run mixed workspaces with `nx release publish --dry-run` or
  `NX_DRY_RUN=true`, which keep every cargo and npm publish dry (README).
  Cargo dependency edges now resolve through the pinned cargo package name,
  so a crate whose Nx project carries a different name (JS package name or a
  `project.json` rename) keeps its graph edges.
  Target-name change for those crates only → **minor** bump (D-008). If you
  invoked `nx build`/`nx test` on such a crate to run cargo, use
  `cargo-build`/`cargo-test` (or map them explicitly in `project.json`).
- Cargo/toolchain failures now surface as structured nxrust diagnostics
  (DIAG-002). A missing `cargo`, an uninstalled toolchain channel or target, a
  nightly-only invocation, or an unsafe `rust-toolchain` literal are classified
  from the cargo/rustup spawn outcome and rendered through the `formatDiagnostic`
  envelope with a stable slug code (`nxrust:cargo-not-found`,
  `nxrust:toolchain-not-installed`, `nxrust:target-not-installed`,
  `nxrust:nightly-required`, `nxrust:invalid-toolchain-literal`) and an
  actionable `rustup ...` fix, instead of a bare shell error. Unknown cargo
  output (rustc compile errors) still passes through untouched. `command:`
  redaction now also covers `--token`-style flags. Codes are part of the public
  contract (D-D5) → **minor** bump (D-008). See `docs/diagnostics.md`.
- New `@eddacraft/nxrust:cache-report` generator (alias `cache-info`) — a
  read-only cache-observability report. For each inferred Rust crate it prints,
  per nxrust target, the effective `inputs`, `outputs`, the environment-variable
  allowlist that participates in the cache key, and the resolved target-dir root
  (honouring a relocated `CARGO_TARGET_DIR` via the same rule the inference path
  uses). Pass `--project <name>` to scope it to one project, or `--json` for
  structured output. It reads the contract straight off the project graph that
  nxrust already inferred and makes no edits, so it is safe to run in CI. Unlike
  `doctor` (which warns about problems), this just answers "what is in my cache
  key and where do artefacts land?". New generator → **minor** bump (D-008).
  Anvil's #7 upstream ask.
- New `@eddacraft/nxrust:add-rust-reference` generator — wires a JS/TS project
  to a sibling Rust crate with the D-009 cross-language test-seam contract.
  It explicitly overrides the JS project's `test.dependsOn` to sever the
  inherited workspace `^build` (so a JS test never triggers a transitive cargo
  build and serialises on the workspace `target/` lock, ISS-001), preserving any
  sibling deps. Pass `--consumesArtifactAtBuildTime` to retain `^build` for the
  legitimate case where the JS build imports the Rust artefact at TS build time
  (e.g. a WASM module bundled into webpack/Vite); a NAPI `.node`, loaded at
  require time, should leave it off. Idempotent. This is the kind-agnostic seam
  core that future `add-napi` / `add-wasm-reference` generators wrap, so the
  D-009 contract has a single implementation. Anvil's #3 upstream ask.
- New `@eddacraft/nxrust:doctor` generator — a read-only workspace diagnostic.
  Its first check finds cross-language `^build` test seams: a JS project whose
  `test` target inherits the workspace-default `^build` across a dependency edge
  to a Rust crate, which silently routes every JS test through a transitive
  cargo build and serialises on the workspace `target/` lock (ISS-001;
  anvil-001#1729 measured 40m03s → ~52s once severed). `doctor` reports each
  seam with a structured diagnostic and the fix; it makes no edits, so it is
  safe to run in CI. Backed by a shared `formatDiagnostic` helper (with secret
  redaction). Anvil's #2 upstream ask (unblocks Anvil ADR-049).
- Relocation-aware build output caching: when the cargo target directory is
  relocated via a `--target-dir` option, the `CARGO_TARGET_DIR` env var, or
  (per-target) option, inferred `build` outputs now follow it with the same
  narrow per-binary/per-rlib paths used for the default `target/`, instead of
  falling back to the wide whole-`target/` escape hatch. Relocated worktrees
  (e.g. a per-worktree `CARGO_TARGET_DIR` set via direnv) therefore get real
  Nx cache **reuse** rather than safe-but-empty cache misses. A custom target
  triple or custom profile still uses the wide escape hatch, since those
  reshape the artefact path. The env var is read when the project graph is
  computed; a relocation that changes mid-session needs `nx reset` to
  recompute the graph. Cache-rule change → **minor** bump (D-008). Anvil's #1
  upstream ask (tracks Anvil DEVENV-003).
- Add the Anvil Plan Spec support files used to track project planning,
  validation rules, and execution checklists in-repo.
- Move APS tooling into the `.aps/` layout, including the `aps` CLI wrapper,
  shell hooks, lint/orchestration helpers, and scaffold templates.
- Initialise repository-wide formatting with `oxfmt` and apply the resulting
  formatting updates across source, tests, docs, and fixtures.

## 0.3.0 — 2026-06-14

- Per-crate target option defaults via `[package.metadata.nxrust.targets.<name>]`
  in `Cargo.toml` (e.g. `[package.metadata.nxrust.targets.test]
all-features = true`), so per-crate tuning needs no `project.json`. A
  `toolchain` declared this way (or package-wide via
  `package.metadata.nxrust.toolchain`) feeds both the executor invocation
  (`cargo +<channel>`) and the target's cache-key runtime input
  (`rustup run <channel> rustc -Vv`), keeping toolchain updates
  cache-correct. Guard rails: the cargo `package` pin cannot be overridden,
  `fmt-check` cannot be flipped into a mutating cached target, `lint`
  follows the `clippy` table so the alias never diverges, and malformed or
  unknown entries warn and are ignored rather than breaking the graph.
  Consumer-explicit `project.json` targets still take precedence. **Minor**
  bump (D-008).

- Infer a `lint` target on every Rust crate as an exact alias of `clippy`
  (D-T4), so ecosystem-wide invocations like `nx run-many -t lint` and
  `nx affected -t lint` cover Rust crates alongside JS projects. `clippy`
  stays the canonical name; both targets share the same executor, cache
  inputs, and pinned package. Adding an inferred target name is a **minor**
  bump (D-008). This completes the inferred default target set for the
  canonical zero-`project.json` case: `build`, `check`, `clippy`, `lint`,
  `fmt`, `fmt-check`, `test`, `run` (binary crates), and
  `nx-release-publish` (publishable crates).

## 0.2.0 — 2026-06-10

- Infer Nx project `tags` from `[package.metadata.nxrust] tags = [...]` in a
  crate's `Cargo.toml`. A crate that declares the key acquires those tags on
  its inferred Nx project with no `project.json`; Nx then merges them with any
  `project.json` tags (its `mergeProjectConfigurations` unions and
  de-duplicates across sources). The table is read from the `package.metadata` that
  `cargo metadata` already emits — no separate manifest parse, so
  `cargo metadata` stays the single authoritative source. A malformed `tags`
  value (anything other than an array of strings) warns and is ignored rather
  than failing graph construction. This changes the inferred project's `tags`
  set for adopters already writing the key, hence the **minor** bump (D-008).

- Add `applyCrossLanguageTestSeam` / `severCrossLanguageTestEdge` helpers
  (exported from the package root). They sever the inherited `^build` from a
  JS project's `test` target so a JS test never triggers a transitive cargo
  build and serialises on the workspace `target/` lock — the D-WN4 contract.
  An opt-in (`consumesArtifactAtBuildTime`) retains `^build` for builds that
  genuinely import the Rust artefact at TS build time. Additive; no
  graph-shape change. Empirical anchor: eddacraft/anvil-001#1729 (46×).
- `test` target now declares `outputs: []` instead of caching the
  workspace `target/` directory. `cargo test` reuses the `target/`
  populated by `build`, so per-crate test targets do not own that
  output; snapshotting the full dir into `.nx/cache` for every test
  target dominated wall-clock with disk I/O on real workspaces. Test
  results remain cacheable by exit code. Fix ported from
  eddacraft/anvil.

## 0.1.1 — 2026-05-08

Bug fixes for two consumer-surfaced defects in 0.1.0.

- Pin the cargo package name on every inferred target. Previously the cargo
  executor fell back to the Nx project name, so when another plugin (e.g.
  `@nx/js` for napi-rs bindings) renamed the project from the cargo crate
  name to a scoped JS package name, cargo received `-p @scope/name` and
  rejected the invocation with `unexpected prerelease field`.
- Filter executor options against a per-subcommand allowlist before
  forwarding to cargo. Nx merges unrelated CLI args (e.g. `--run`,
  `--coverage` from `nx run-many -t test` in mixed JS+Rust workspaces) into
  the test executor's options; without filtering, those landed on cargo's
  argv as `cargo test --run --coverage [object Object]`.

## 0.1.0 — 2026-05-08

Initial release.

- Executors: `build`, `check`, `clippy` (alias `lint`), `fmt`, `run`, `test`, `release-publish`.
- Generators: `init`, `crate` (with `--bin` flag), `binary`, `library`, `release-version`.
- Project-graph plugin that parses `cargo metadata` into Nx nodes and dependency edges.
- Apache-2.0 licensed.
