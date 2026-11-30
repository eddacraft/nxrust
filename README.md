# nxrust

**The Cargo-native Nx plugin for Rust workspaces.** Cargo stays the build
engine; `nxrust` makes Cargo workspaces feel native inside Nx by inferring
Rust crates from `cargo metadata`, wiring Cargo tasks as Nx executors, and
modelling crate dependencies in the Nx project graph so `nx affected`,
caching, and release work the same way across Rust crates and TypeScript
projects.

Apache-2.0, Nx 22 / 23 / 24, single npm package. See
[`docs/product-spec.md`](./docs/product-spec.md) for the long-form product
thesis and roadmap, and [`plans/`](./plans/) for the live work plan.

## Install

```sh
pnpm add -D @eddacraft/nxrust
# or: npm i -D @eddacraft/nxrust  / yarn add -D @eddacraft/nxrust
```

Then run the init generator — `nx add @eddacraft/nxrust` does both steps in
one go:

```sh
nx g @eddacraft/nxrust:init
```

`init` registers the plugin in `nx.json` (pass `--addPlugin=false`, or set
`NX_ADD_PLUGINS=false`, to skip that), adds the `rustSources` /
`rustWorkspace` named inputs every inferred target hashes, and writes a
`Cargo.toml` workspace root and `rust-toolchain.toml` when they are missing.
The resulting `nx.json` entry is:

```json
{
  "plugins": ["@eddacraft/nxrust"]
}
```

### Nx compatibility

| nxrust     | Nx (`@nx/devkit` peer) | Node.js (`engines`)       |
| ---------- | ---------------------- | ------------------------- |
| Unreleased | 22.6.5+, 23.x, 24.x    | `^20.19.0 \|\| >=22.12.0` |
| 0.1 – 0.3  | 22.6.5+                | `>=20.0.0`                |

**Node.js support source.** Nx publishes no `engines` field; its official
Node matrix is the table in Nx's docs source
(`astro-docs/src/content/docs/technologies/node/introduction.mdoc`), which the
retired `nx.dev/.../nx-nodejs-typescript-version-matrix` URL now redirects
to. At the `24.1.0` tag it reads:

| Nx             | Node.js (official)             |
| -------------- | ------------------------------ |
| 23.x (current) | 26.x, 24.x, ^22.12.0           |
| 22.x           | 26.x, 24.x, ^22.12.0, ^20.19.0 |

That table has **no 24.x row** yet. For Nx 24 the best available evidence is
Nx's own CI at `24.1.0` (`.github/workflows/e2e-matrix.yml` runs Node 22, 24
and 26) and the Nx 23 floor; Nx only drops Node versions in a major. nxrust's
`engines` is the union of the official rows for the majors it supports, so a
Node 20.19 workspace must stay on Nx 22, and Nx 23/24 need Node 22.12+.
`engines` is nxrust's own declaration, not Nx's support statement.

**What is actually tested** (anything else is supported by contract only):

| Check                                                    | Nx                          | Node.js                          | Rust                              |
| -------------------------------------------------------- | --------------------------- | -------------------------------- | --------------------------------- |
| Unit tests, typecheck, e2e smoke, cache matrix (CI)      | 24.1.0                      | 24.x (`setup-node` `24`)         | stable (`dtolnay/rust-toolchain`) |
| e2e smoke + declaration check (CI `nx-compat`)           | 22.7.12, 23.3.3             | 24.x                             | stable                            |
| e2e smoke on the declared floors (CI `node-floor`)       | 22.7.12                     | 20.19.0                          | stable                            |
|                                                          | 22.7.12, 23.3.3, 24.1.0     | 22.12.0                          | stable                            |
| Fresh `create-nx-workspace` (CI `generated-workspace`)   | 24.1.0                      | 24.x                             | stable + clippy/rustfmt           |
| Intercepted dry-run publishes (CI `publish-dry-run`)     | 22.7.12, 23.3.3, 24.1.0     | 20.19.0, 22.12.0, 24.x           | stable                            |
| Local verification of this release                       | 22.7.12, 23.3.3, 24.1.0     | 26.13.1, 22.12.0, 20.19.0 (Nx 22) | 1.100.0                          |

Node 26 is exercised locally only. The floor jobs build nxrust on Node 24 and
run the consumer-side e2e (pack, install, `nx g init`, inference, `list`,
declaration check) on the floor Node.

The plugin exports the canonical `createNodes` hook that Nx 23+ resolves, plus
a `createNodesV2` alias bound to the same implementation for Nx 22. Its
published type declarations use structural types (not `CreateNodes` /
`CreateNodesV2` from `@nx/devkit`, whose names differ between Nx 22 and 24),
and the e2e smoke type-checks them against each tested `@nx/devkit`.

## Why Cargo-native?

`nxrust` treats `cargo metadata` as the source of truth. The plugin's role
is to:

- **infer** Rust projects from your Cargo workspace, without per-crate
  `project.json` boilerplate;
- **wire** Cargo tasks as Nx executors so `nx affected -t test` and
  `nx run-many -t check` work over Rust crates;
- **model** internal and external crate dependencies in the Nx graph so
  changes propagate correctly;
- **orchestrate** Rust release flows through Nx release without losing
  Cargo semantics.

What `nxrust` is **not**: a replacement for Cargo, `rustup`, `clippy`,
`rustfmt`, `nextest`, `cargo audit`, or `cargo deny`. Cargo and its
ecosystem stay the canonical Rust tooling. `nxrust` is the bridge that
lets Nx understand your Cargo workspace.

## Executors

| Executor                            | Wraps           | Cache                             |
| ----------------------------------- | --------------- | --------------------------------- |
| `@eddacraft/nxrust:build`           | `cargo build`   | yes                               |
| `@eddacraft/nxrust:check`           | `cargo check`   | yes                               |
| `@eddacraft/nxrust:clippy` / `lint` | `cargo clippy`  | yes                               |
| `@eddacraft/nxrust:fmt`             | `cargo fmt`     | yes                               |
| `@eddacraft/nxrust:run`             | `cargo run`     | no                                |
| `@eddacraft/nxrust:test`            | `cargo test`    | yes                               |
| `@eddacraft/nxrust:release-publish` | `cargo publish` | no (use via `nx release publish`) |

All executors accept a shared option set:

| Option         | Type                      | Notes                                   |
| -------------- | ------------------------- | --------------------------------------- |
| `toolchain`    | `stable`/`beta`/`nightly` | Translates to `cargo +<toolchain> …`    |
| `target`       | `string`                  | Rust target triple                      |
| `profile`      | `string`                  | `cargo` profile (e.g. `dev`, `release`) |
| `release`      | `boolean`                 | `--release`                             |
| `features`     | `string \| string[]`      | `--features`                            |
| `all-features` | `boolean`                 | `--all-features`                        |
| `target-dir`   | `string`                  | `--target-dir`                          |
| `args`         | `string \| string[]`      | Forwarded after `--`                    |

Individual executors add specialised flags — see each schema.

## Generators

```sh
# Library crate
nx g @eddacraft/nxrust:crate my-crate

# Binary crate
nx g @eddacraft/nxrust:crate my-cli --bin
# or alias:
nx g @eddacraft/nxrust:binary my-cli

# Library alias
nx g @eddacraft/nxrust:library my-lib
```

Generated crates are added to the root `Cargo.toml` `[workspace.members]`
(comments preserved via `@ltd/j-toml`) and get a minimal `project.json`
pre-wired to the plugin's executors.

Read-only workspace reports (safe in CI; they never edit files):

```sh
nx g @eddacraft/nxrust:list [project] [--json]          # inferred crates, targets, crate deps
nx g @eddacraft/nxrust:cache-report [project] [--json]  # cache inputs/outputs/env per target
nx g @eddacraft/nxrust:doctor                           # cross-language ^build test seams
```

To see why a crate is affected, use Nx's own `nx affected -t check --explain`
(Nx 23+) — see [`docs/recipes/explain-affected.md`](./docs/recipes/explain-affected.md).

## Inferred targets

Every Cargo workspace member is inferred as an Nx project with a default
target set — no `project.json` required for the canonical case:

| Target                   | Wraps                            | Notes                                                                |
| ------------------------ | -------------------------------- | -------------------------------------------------------------------- |
| `build`, `check`, `test` | `cargo build` / `check` / `test` | cacheable                                                            |
| `clippy`, `lint`         | `cargo clippy`                   | `lint` is an exact alias so `nx run-many -t lint` covers Rust crates |
| `fmt-check`              | `cargo fmt --check`              | cacheable; the CI gate                                               |
| `fmt`                    | `cargo fmt`                      | mutates files, not cached                                            |
| `run`                    | `cargo run`                      | binary crates only                                                   |
| `nx-release-publish`     | `cargo publish`                  | publishable crates only; invoked by `nx release publish`             |

Every inferred target pins the cargo package name in its options, so the
crate keeps working even when another plugin renames the Nx project.

**Crates that back a JS package.** When a crate root (other than the
workspace root) also holds a `package.json` that Nx infers as a JS project —
it is in your package-manager workspaces, sits next to a `project.json`, or
`NX_INFER_ALL_PACKAGE_JSONS=true` — Nx merges the crate and the JS package
into one project (the napi-rs / wasm-pack layout) and the JS tooling keeps
`build`, `test` and `lint`. nxrust then emits its cargo targets as `cargo-build` and `cargo-test`
(no `lint` alias; `clippy`, `check`, `fmt`, `fmt-check` keep their names) and
marks the project with `metadata.nxrust.backsJsPackage: true`. The JS
package also owns `nx-release-publish` (so `nx release publish` publishes the
npm package); a publishable crate's `cargo publish` is the explicit
`cargo-release-publish` target instead, and never runs as part of
`nx release` for such a crate. Cargo publish targets order only the cargo
publishes of their in-workspace cargo dependencies (a JS-backed dependency via
its `cargo-release-publish`, never an npm publish) and forward `--dryRun` and
other CLI params to them. Any nxrust cargo publish inside a run that is a dry
run anywhere (`--dryRun` on any task, or `NX_DRY_RUN=true` from
`nx release publish --dry-run`) runs `cargo publish --dry-run`; a `--package`
override that differs from a target's crate is rejected.

**Dry-running publishes in a mixed Rust/JS workspace.** nxrust guarantees
its own cargo publishes are dry in any dry run. It cannot make *npm*
publishes dry: those belong to `@nx/js`.

| Invocation | Cargo publishes | npm publishes |
| --- | --- | --- |
| `nx release publish --dry-run` (JS release groups) | dry | dry |
| `NX_DRY_RUN=true nx run <project>:nx-release-publish` | dry | dry |
| `nx run <plain-crate>:nx-release-publish --dryRun` / `<binding>:cargo-release-publish --dryRun` | dry | none scheduled |
| `nx run-many -t nx-release-publish cargo-release-publish --dryRun` | dry | dry |
| **`nx run <js-package>:nx-release-publish --dryRun`** | dry | **NOT dry for its npm dependencies** |

The last row is unsafe: `@nx/js`'s npm `nx-release-publish` depends on
`^nx-release-publish` without forwarding `--dryRun`, so an upstream workspace
JS package would be published for real (an `@nx/js`/Nx limitation, shown by
`pnpm e2e:publish` scenario S2). Use `nx release publish --dry-run` or
`NX_DRY_RUN=true` instead. Rust crates can't join an `nx release` group yet
(Nx needs Rust version actions, which nxrust does not ship). Cargo
dependency edges follow the crate even though the project carries the JS
package name. Metadata target tables keep their canonical names
(`targets.test` configures `cargo-test`). A single crate at the workspace
root, or a crate with a stray `package.json` outside the workspaces, keeps
the standard names.
Targets declared in a `project.json` take precedence over inferred ones.

Per-crate option defaults live in `Cargo.toml` — no `project.json` needed:

```toml
[package.metadata.nxrust.targets.test]
all-features = true

[package.metadata.nxrust.targets.build]
toolchain = "nightly"
```

Any option the target's executor accepts can be defaulted this way. A
`toolchain` set here (or crate-wide via `package.metadata.nxrust.toolchain`)
also feeds the target's cache key, so toolchain updates invalidate correctly.
The cargo `package` pin cannot be overridden, and `lint` follows the
`clippy` table so the alias never diverges. Unknown or malformed entries
warn and are ignored.

## Project graph

The plugin runs `cargo metadata --format-version=1` and emits:

- **Nx project nodes** for every workspace member (keyed by its directory).
- **External nodes** (`cargo:<name>`) for every registry / git dependency.
- **Dependency edges** for every direct dependency resolved via metadata.

This is what makes `nx affected -t test` correct across your Rust crates.

## Requirements

- Node.js `^20.19.0 || >=22.12.0` (Nx 23 and 24 need ≥ 22.12) — see
  [Nx compatibility](#nx-compatibility)
- Nx 22.6.5+, 23 or 24
- Cargo on `PATH`
- A Cargo workspace at the Nx workspace root (or a single crate at root)

## Roadmap

See [`docs/product-spec.md`](./docs/product-spec.md) §8 for the long-form
roadmap, and [`plans/index.aps.md`](./plans/index.aps.md) for the module
breakdown and per-module status. Headlines:

- **v0.2 — Solid.** Zero-`project.json` target inference, `fmt`/`fmt-check`
  split, `no-default-features`, toolchain + env hashing, narrower target
  outputs, actionable error messages.
- **v0.3 — Compelling.** `nextest`, `audit`, `deny`, `doc`, Criterion
  `bench`, synthetic `rust-workspace` project, `package.metadata.nxrust`
  overrides, inferred configurations.
- **v0.4 — Adoption-ready.** `migrate-from-monodon` generator, WASM and
  NAPI executors, `create-nx-workspace` preset, docs site, Nx
  Console-friendly schemas, example workspaces.
- **v1.0 — The Rust Nx plugin.** Stable inference contract, stable release
  support, semver-backed schemas, Nx version compatibility matrix.

Work is consumer-driven — see the per-item promotion rule in
[`plans/index.aps.md`](./plans/index.aps.md). No speculative builds.

## License

Apache-2.0 © eddacraft. See [LICENSE](./LICENSE).

This project does not contain code copied from `@monodon/rust`; it
references the public API shape only. `cargo metadata` is the official Rust
tooling contract. Where Monodon-MIT code is borrowed in future modules
(per index decision D-001), it is attributed in a top-of-file comment and
in `THIRD-PARTY-NOTICES.md`.

## Acknowledgements

Thanks to the author of `@monodon/rust`; that project established the shape
of Rust support many Nx users expect.
