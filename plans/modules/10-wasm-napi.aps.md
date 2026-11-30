<!-- APS Module: 10-wasm-napi -->
<!-- Status: In Progress -->

# WASM and NAPI

`wasm-pack` and `napi-rs` executors and generators. Closes the
Monodon-parity surface for Node-native and browser-targeted Rust crates.

| ID        | Owner     | Status                                                                       |
| --------- | --------- | ---------------------------------------------------------------------------- |
| WASM-NAPI | eddacraft | In Progress (WN-001 Released 0.2.0; WN-002 Complete on main — pending next minor; Anvil #3) |

## Purpose

Spec §6.10 says: some Rust workspaces need WASM (browser/edge) or
Node-native module support, and Monodon already exposes this shape, so
compatibility expectations exist. But WASM and NAPI should not dominate
the core plugin model — they are optional capability packs.

This module ships the executors and generators that bring nxrust to
parity with `@monodon/rust`'s WASM/NAPI surface, while keeping the core
Cargo-native plugin uncluttered. It absorbs the WASM/NAPI items from the
original `02-monodon-parity` module (now refactored away).

## In Scope

**NAPI (`napi-rs`):**

- `napi` executor — wraps `napi build` and `napi prepublish` for napi-rs
  crates that produce a Node-loadable `.node` binary.
- `add-napi` generator — converts an existing Rust crate into a napi-rs
  crate: Cargo manifest deltas (`crate-type = ["cdylib"]`,
  `napi-derive` dep, `napi-build` build-script), `package.json` shape for
  the sibling JS package, `napi.config.json` baseline.
- `create-napi-npm-dirs` generator — generates per-target npm
  sub-package directories that napi-rs expects for prebuilt
  platform-specific binaries (e.g. `npm/darwin-arm64`,
  `npm/linux-x64-gnu`).

**WASM (`wasm-pack`):**

- `wasm-pack` executor — wraps `wasm-pack build` for crates targeting
  `wasm32-*`. Supports `--target` (`bundler`, `nodejs`, `web`,
  `no-modules`), `--release`, `--scope`, output directory.
- `add-wasm` generator — converts an existing Rust crate into a
  `wasm-pack`-buildable crate: `crate-type = ["cdylib", "rlib"]`,
  `wasm-bindgen` dep, sibling `pkg.json` shape.
- `add-wasm-reference` generator — wires a JS/TS project to consume a
  sibling `wasm-pack` crate: dep in the JS `package.json`, optional types
  entry, bundler-specific glue (Vite/webpack/Next).

**Cross-language `dependsOn` contract (ISS-001):**

- `add-wasm-reference` and `add-napi` MUST NOT emit a `dependsOn` shape on
  the JS side that inherits the workspace-default `^build` test
  dependency. The generator's emitted JS target config explicitly overrides
  `test.dependsOn` to a narrow form (`[]` by default; consumer opts in to
  `^build` only when their JS build actually imports the Rust artefact at
  TS build time — e.g. a WASM module bundled into a webpack/Vite build).
- The opt-in shape is a generator flag (e.g. `--js-build-depends-on-rust`)
  and is documented in the generator's `schema.json` description.
- Rationale: see ISS-001 in [`plans/issues.md`](../issues.md). Anvil's
  PR #1729 (40m → 52s, 46× speedup) is the empirical anchor.
- NAPI follows the same default — the `.node` binary is loaded at
  `require` time, not at JS build time, so a JS `tsc` never needs the
  Rust artefact present.

**Cache:**

- `napi` and `wasm-pack` executors cache the build artefact directory
  (`.node` for napi, `pkg/` for wasm). Cache rules inherit from
  [04-cache-semantics](./04-cache-semantics.aps.md) — toolchain + target
  triple + features participate in the key.
- WASM target triples (`wasm32-unknown-unknown` etc.) participate
  explicitly so a `--target=web` cache hit cannot satisfy a
  `--target=nodejs` invocation.

**Borrow vs rewrite:**

- Per index D-001 (and the original 02-monodon-parity's D-P2), borrowing
  from `@monodon/rust` (MIT) is permitted where it saves real time.
- Borrowed code carries a top-of-file attribution comment naming the
  source file and commit SHA, plus a `THIRD-PARTY-NOTICES.md` entry
  preserving the MIT licence text.
- Borrow vs rewrite decision is recorded per item at promotion time;
  napi-rs v3 may have shipped a new CLI shape that makes a borrow stale,
  in which case rewriting is cheaper.

## Out of Scope

- `create-nx-workspace` preset (workspace bootstrap) — that's
  [16-adoption-and-docs](./16-adoption-and-docs.aps.md). The original
  02-monodon-parity grouped them; they are split because preset is
  packaging-different (must be reachable without the plugin already
  installed).
- Generic `ffi` crate generator (cdylib for non-Node, non-WASM cases) —
  that's [07-generators](./07-generators.aps.md).
- Publishing the resulting npm packages — that flow uses the consumer's
  existing `nx release publish` for the JS sibling; the Cargo side uses
  [08-release-support](./08-release-support.aps.md).
- `wasm-bindgen`-only flows that bypass `wasm-pack`. Possible later, not
  in this module's first cut.

## Interfaces

### Depends On

- `napi-rs` CLI (`@napi-rs/cli`) on PATH or in the consumer's
  `devDependencies`.
- `wasm-pack` binary on PATH (`cargo install wasm-pack`, or the official
  `wasm-pack` installer script / pre-built binary release).
- v0.1's executor and generator scaffolding utilities.
- [03-target-inference](./03-target-inference.aps.md) — for inferring the
  `napi` / `wasm-pack` targets on appropriately-shaped crates.
- [04-cache-semantics](./04-cache-semantics.aps.md) — output narrowing
  rules for WASM/NAPI artefacts.
- [07-generators](./07-generators.aps.md) — shared generator helpers.

### Exposes

- Executors: `napi`, `wasm-pack`.
- Generators: `add-napi`, `add-wasm`, `add-wasm-reference`,
  `create-napi-npm-dirs`.
- Cache contract for WASM/NAPI artefact directories.

## Constraints

- **Attribution mandatory for borrowed code.** Top-of-file attribution
  comment + `THIRD-PARTY-NOTICES.md` entry preserving the MIT licence
  text. Stripping attribution to make a file "look fresh" is not
  permitted.
- **Apache-2.0 stays the umbrella licence.** Borrowed MIT code is
  compatible; do not introduce dependencies under copyleft licences.
- **Borrow, but verify.** Borrowed code passes nxrust's TypeScript
  strict mode, ESLint config, and Vitest suite. Adapt monodon's patterns
  to nxrust's existing helpers (`buildCargoArgs`, `inferProjectConfig`)
  rather than importing monodon's full abstraction tree.
- **One executor/generator per PR.** Bundled drops make review hard and
  rollback harder.
- **napi-rs CLI version pinning.** Document the supported napi-rs CLI
  version range; reject earlier/later with a diagnostic.
- **Tool-presence detection.** Missing `napi` or `wasm-pack` ⇒
  diagnostic via [14-diagnostics](./14-diagnostics.aps.md), never raw
  shell error.
- **Cross-language edges never inherit `^build`.** `add-wasm-reference`
  and `add-napi` emit JS-side target config that explicitly overrides
  `test.dependsOn` so adopters with a workspace-default
  `test.dependsOn: ["^build"]` do not pay a transitive cargo build per
  JS test invocation. Opt-in only when the JS build actually consumes the
  Rust artefact at TS build time. See D-WN4.

## Ready Checklist

Promote individual Work Items to Ready when:

- [ ] A real consumer asks for NAPI or WASM (per D-007).
- [ ] The consumer's use case is captured (which executor/generator,
      against which crate shape, with which command shape).
- [ ] Monodon's current implementation is read; a borrow vs. rewrite
      decision is recorded.
- [ ] A Work Item is drafted scoped to the specific item being promoted.
- [ ] The other items stay Proposed.

## Work Items

### WN-001: Cross-language test-seam contract helper (D-WN4)

- **Status:** Released (implementation + 19 unit tests complete; PR
  [#21](https://github.com/eddacraft/nxrust/pull/21) squash-merged to `main`
  (`67bd4f1`) on 2026-06-09. Helper shipped at `src/utils/cross-language-edges.ts`
  and exported from `src/index.ts`. Released in `@eddacraft/nxrust@0.2.0`
  on 2026-06-10; release commit `b8d7f4b`, tag `v0.2.0`. Full gate green at
  release (build · 152 tests · e2e).)

- **Intent:** Provide the reusable utility that enforces D-WN4 — given a JS
  project that depends on a Rust crate, sever the workspace-default
  `^build` from that JS project's `test` target so a JS test never pulls a
  transitive cargo build and serialises on the workspace `target/` lock.
  Trigger: Anvil PR `eddacraft/anvil-001#1729` / ISS-001 (46× speedup);
  D-WN4 is already ratified (and lifted to index D-009), so the contract is
  decided — only the code-authoring is outstanding. Promotes per D-007.
- **Scope / Non-scope:** Ships the contract _helper_ + tests only. The
  `add-wasm-reference`, `add-napi`, `add-wasm` generators and the `napi` /
  `wasm-pack` executors stay **Proposed** — no consumer has asked for those
  executables, and building them would be the speculative work D-007 forbids.
  When the first of those generators _is_ promoted, it consumes this helper
  rather than re-deriving the `dependsOn` shape; until then the helper is also
  callable directly by a consumer wiring a cross-language edge by hand.
- **Expected Outcome:** A `src/utils` helper accepts a JS project's
  `ProjectConfiguration` (or its `test` `TargetConfiguration`) and returns it
  with `test.dependsOn` set to an explicit value that **excludes** `^build`
  (empty by default), overriding any workspace-default `test.dependsOn:
["^build"]`. A `consumesArtifactAtBuildTime` opt-in retains `^build` for the
  legitimate case where the JS build imports the Rust artefact at TS build
  time (WASM bundled into webpack/Vite, generated `.d.ts` consumed by `tsc`).
  Pre-existing non-`^build` `dependsOn` entries on the JS `test` target are
  preserved; only the `^build` token is stripped. Idempotent — applying twice
  is a no-op.
- **Validation:** `pnpm test` — unit suite over the helper asserting: (a)
  `^build` stripped from a JS `test.dependsOn` that had only `^build`; (b)
  sibling non-`^build` deps preserved; (c) opt-in flag retains `^build`; (d)
  idempotency. `pnpm typecheck` green. Ships as a **minor** bump with a
  CHANGELOG entry (new exported utility; no graph-shape change, additive).

### WN-002: `add-rust-reference` seam generator (D-009 / D-WN4)

- **Status:** Complete (2026-06-21, on main — pending next minor release;
  Anvil's #3 upstream ask. First slice under D-011. Reconciled 2026-08-10.)
- **Intent:** Kind-agnostic generator that applies the WN-001 cross-language
  test-seam contract to a JS/TS project consuming a Rust crate.
- **Expected Outcome:** `nx g @eddacraft/nxrust:add-rust-reference
  --project <js> --crate <rust>` severs inherited `^build` from the JS
  `test` target by default (retains under `--consumesArtifactAtBuildTime`).
- **Validation:** `pnpm test` — severs `^build` by default, preserves sibling
  deps, retains under the opt-in, materialises a severed `test` when the JS
  project has none, idempotent, warns on a non-Rust `--crate`.

The kind-agnostic generator that applies the cross-language test-seam
contract to a JS/TS project consuming a Rust crate, turning the WN-001
_helper_ into an invokable `nx g @eddacraft/nxrust:add-rust-reference
--project <js> --crate <rust>`. It reads the JS project config, applies
`severCrossLanguageTestEdge` (severing the workspace-default `^build` by
default; retaining it under `--consumesArtifactAtBuildTime`), writes back an
explicit `test.dependsOn`, and warns if `--crate` is not an nxrust crate.
Idempotent; `skipFormat` supported.

- **Scope / non-scope.** This is _only_ the `test.dependsOn` seam — the part
  every cross-language edge needs and that Nx gets wrong by default (ISS-001).
  The binding-specific scaffolding of `add-napi` (manifest `crate-type =
["cdylib"]`, `napi-derive`, npm dirs) and `add-wasm-reference` (bundler glue,
  `pkg/` wiring) stays **Proposed** — those promote per D-007 against a
  consumer's actual napi-rs / wasm-pack version with a borrow-vs-rewrite
  decision, and will _wrap_ this generator rather than re-derive the seam. The
  `napi` / `wasm-pack` executors likewise stay Proposed.
- **Why a kind-agnostic name.** Resolves the module Open Question (merge vs
  split) in favour of a shared seam core: `add-napi` / `add-wasm-reference`
  become thin binding-specific wrappers over `add-rust-reference`, so the
  D-009 contract has exactly one implementation. Adding it to `generators.json`
  is the promotion D-WN2 anticipates (it is the seam core, not napi/wasm
  tooling).
- **Validation.** `pnpm test` — severs `^build` by default, preserves sibling
  deps, retains under the opt-in, materialises a severed `test` when the JS
  project has none, idempotent, warns on a non-Rust `--crate`, and surfaces a
  clear error for a missing project. New generator → **minor** bump (D-008).

_Further items (the `napi` / `wasm-pack` executors and the `add-napi` /
`add-wasm` / `add-wasm-reference` scaffolding generators) stay Proposed and
promote individually on real-consumer asks per D-007 — same gate as the
original 02-monodon-parity module before refactor._

## Risks & Mitigations

| Risk                                                                                             | Impact | Likelihood | Mitigation                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------ | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Borrowed monodon code drifts from upstream and we miss a bug fix                                 | medium | medium     | Record source commit SHA in file header; periodically diff against upstream when an issue lands                                                                                                               |
| napi-rs / wasm-pack ecosystem moves faster than borrowed code                                    | medium | medium     | Validate against the consumer's actual napi-rs/wasm-pack version at promotion time; do not promote against a stale monodon snapshot                                                                           |
| Attribution stripped accidentally during refactor                                                | medium | low        | `THIRD-PARTY-NOTICES.md` is the source of truth; CI lint that fails on borrowed-file attribution loss is a v0.4 candidate                                                                                     |
| WASM artefact caching across target triples mixes browser and nodejs builds                      | high   | medium     | Target triple participates in cache key; tested in [04-cache-semantics](./04-cache-semantics.aps.md) fixture matrix                                                                                           |
| `add-wasm-reference` glue lags behind bundler upgrades (Vite/webpack/Next)                       | medium | medium     | Template snapshot date in each glue file's comment; bump templates as part of v0.x line                                                                                                                       |
| Cross-language edge inherits workspace `^build` test default, serialising JS tests on cargo lock | high   | high       | D-WN4: generator pins narrow `dependsOn` on JS side, opt-in for real artefact consumption; recipe in [16-adoption-and-docs](./16-adoption-and-docs.aps.md). Empirical anchor: anvil-001 PR #1729 (40m → 52s). |

## Decisions

- **D-WN1:** Borrow vs rewrite is per item, decided at promotion time
  against the consumer's actual napi-rs/wasm-pack version. _Accepted
  (inherits index D-001)._
- **D-WN2:** WASM and NAPI stay optional capability packs, not part of
  the core plugin model. They do not appear in `executors.json` /
  `generators.json` until promotion. _Accepted (inherits spec §6.10)._
- **D-WN3:** `create-nx-workspace` preset is **not** in this module —
  preset lives in [16-adoption-and-docs](./16-adoption-and-docs.aps.md).
  Different scope (workspace-bootstrap vs in-workspace generator).
  _Accepted 2026-05-17 (refactor decision)._
- **D-WN4:** Cross-language edges constructed by `add-wasm-reference`
  and `add-napi` default to **empty** `test.dependsOn` on the JS side,
  explicitly overriding any workspace-default `^build`. The generator
  exposes an opt-in flag for cases where the JS build actually consumes
  the Rust artefact at TS build time (e.g. WASM bundled into webpack/Vite).
  Rationale: cargo `target/` lock contention silently turns a 52-second
  test suite into a 40-minute one when every JS test pulls a transitive
  cargo build. Empirical anchor: anvil-001 PR #1729 — 46× speedup after
  splitting `test:js && test:rust`. Tracked as ISS-001.
  _Accepted 2026-05-20 (consumer-driven, per D-007). Lifted to
  index-level [D-009](../index.aps.md#decisions) on 2026-05-20 so the
  rule binds future cross-language generators outside this module._
- **D-WN5:** A crate whose root (never the workspace root) also holds a
  `package.json` that Nx itself infers as a project — matched by the
  package-manager workspace globs (via Nx's own matcher), next to a
  `project.json`, or `NX_INFER_ALL_PACKAGE_JSONS=true` — is a **JS-backed
  crate** (napi-rs / wasm-pack layout). JS-backedness is part of the graph
  cache fingerprint, and `createDependencies` maps cargo packages to Nx
  projects through the pinned `package` option so edges survive the JS name. Nx merges it with the JS
  package into one project, and the JS tooling owns the contested names
  there: nxrust emits its cargo targets as `cargo-build` / `cargo-test`,
  drops the `lint` alias (`clippy` stays), keeps every uncontested name
  (`check`, `clippy`, `fmt`, `fmt-check`, `run`), and records
  `metadata.nxrust = { cargoPackage, backsJsPackage: true }` on the project.
  Metadata target tables stay keyed by canonical names (`targets.test` drives
  `cargo-test`). A `project.json` can still map `test` to
  `@eddacraft/nxrust:test` explicitly. `nx-release-publish` follows D-WN6.
  Graph-shape change → minor (D-008). Fixes the WN-003
  defect (Anvil ISS-004 #6). _Accepted 2026-11-30._
- **D-WN6:** On a JS-backed crate the JS package owns `nx-release-publish`;
  a publishable crate's cargo publish is emitted as `cargo-release-publish`
  (same executor and options), never under the release name. Every cargo
  publish target orders only *cargo* publishes of its in-workspace
  normal/build deps, named explicitly by **cargo package name** (never
  `dependencies: true`, because a JS-backed project's Nx deps include its
  package.json workspace deps, whose `nx-release-publish` is npm): plain
  upstream crates via `{ target: "nx-release-publish", projects: [...] }`,
  JS-backed upstream crates via `{ target: "cargo-release-publish",
  projects: [...] }`. nxrust's createNodes names each crate project after
  its cargo package, so Nx's project-name substitution rewrites these to the
  final names (project.json `name`, JS package `name`, `package.json#nx.name`).
  All entries use `params: "forward"`. The release-publish executor adds a
  **dry-run interlock** — if `NX_DRY_RUN=true` (set by `nx release publish
  --dry-run`) or any task in the run has a `dryRun` override, it runs
  `cargo publish --dry-run` — which also covers publish tasks scheduled by
  targets nxrust does not own (`@nx/js`'s npm publish following its own
  `^nx-release-publish` into a crate). It rejects a `package` override that
  differs from the crate pinned in the target's options or active
  configuration. Proven by `pnpm e2e:publish`: real Nx publish tasks with
  recording cargo/npm/pnpm shims (registry writes never forwarded) on Nx
  22.7.12/Node 20.19.0, 23.3.3/22.12.0 and 24.1.0/22.12.0+26; against the
  pre-fix head `189654d` the same harness records a live `cargo publish -p
  core` during `--dryRun` and an npm publish reached from a cargo publish.
  **Guarantee boundary:** nxrust guarantees its cargo publishes only. A
  direct `nx run <js-package>:nx-release-publish --dryRun` still publishes the
  package's upstream npm dependencies live (`@nx/js` doesn't forward
  `--dryRun` along its own `^nx-release-publish`); the harness exposes this
  (scenario S2, with npm metadata answered locally by a registry stub) and
  proves the supported mixed entrypoints — `nx release publish --dry-run`
  over JS release groups (S6) and `NX_DRY_RUN=true` (S5) — keep every cargo
  and npm publish dry. Fixing the `@nx/js` edge is out of nxrust's control;
  candidate upstream follow-up: `params: "forward"` on `@nx/js`'s inferred
  `nx-release-publish` dependsOn. Observed before (Nx 24.1.0, temp workspace): with a
  public JS package, `@nx/js:release-publish` silently replaced cargo
  publish; with a private JS package, `nx release publish` would have run
  `cargo publish` for the binding crate. Nx allows one executor per target
  name, so dual npm + crates.io publishing through `nx release` is not
  expressible either way; explicit `cargo-release-publish` is the
  deterministic, plugin-order-independent choice. Graph-shape change →
  minor. _Accepted 2026-11-30._

## Open Questions

- [ ] napi-rs has shipped a v3 with a different build CLI shape. Borrow
      from monodon's `napi` executor or rewrite against napi-rs v3?
      Resolve at promotion time against the consumer's napi-rs version.
- [ ] Should `add-napi` and `add-wasm` merge into a single `add-binding`
      generator with a `--kind` option, or stay split? Split is more
      discoverable; merge is more uniform. Resolve at promotion based on
      which one promotes first.
- [ ] Should `wasm-pack` executor expose `wasm-bindgen` directly for
      lower-level flows, or only via `wasm-pack`? `wasm-pack` covers most
      cases; lower-level is a v0.4+ ask.
- [ ] napi-rs prebuilt-binary publishing flow — does the plugin own the
      "publish per-platform package" loop, or does that stay manual? Most
      consumers use a GitHub Actions matrix; the plugin can stay out of
      the matrix and just wrap the build step.
