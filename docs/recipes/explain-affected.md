# Explaining `nx affected` for Rust crates

_A recipe for answering "why did CI run this crate?" (AFFECTED-001)._

## Short answer

On Nx 23 or newer, ask Nx directly:

```sh
nx affected -t check --explain            # human-readable, one block per changed file
nx affected -t check --explain --verbose  # adds the reason behind every task
nx affected -t check --explain=stdout     # JSON, for scripts and CI annotations
nx affected -t check --explain=reasons.json
```

nxrust does not need its own explainer: every inferred Rust target declares
its affected inputs explicitly, so Nx's native explanation already names the
Cargo-level cause.

## What the reasons mean for a Rust crate

nxrust gives every cacheable target (`build`, `check`, `clippy`, `fmt-check`,
`test`) the same input set:

| Input           | Expands to                                                                                    | Shows up in `--explain` as                         |
| --------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `rustSources`   | `{projectRoot}/src/**/*.rs`, `tests/`, `benches/`, `examples/`, `build.rs`, the crate `Cargo.toml`, crate-local toolchain and `.cargo/config*` | `input-file` naming the crate file                  |
| `rustWorkspace` | `{workspaceRoot}/Cargo.toml`, `Cargo.lock`, `rust-toolchain(.toml)`, `.cargo/config*`         | `input-file` naming the workspace file (every crate) |
| `^rustSources`  | the `rustSources` of every crate this one depends on (Cargo path / workspace deps → Nx edges)  | the dependency's file, against the dependent task   |

Environment variables and `rustc -Vv` / `cargo -V` are part of the **cache
key** but not of `affected`: changing `RUSTFLAGS` causes a cache miss, not an
affected task. Use `nx g @eddacraft/nxrust:cache-report` to see that side of
the contract.

### Example

Editing `Cargo.lock` in a workspace with crates `core` and `cli`:

```json
{
  "affected": {
    "cli:check": [{ "kind": "input-file", "file": "Cargo.lock", "pattern": "Cargo.lock" }],
    "core:check": [{ "kind": "input-file", "file": "Cargo.lock", "pattern": "Cargo.lock" }]
  }
}
```

Every crate is affected because `Cargo.lock` is a workspace-wide input — the
conservative baseline (D-A1). Refining that to "only crates whose resolved
dependencies changed" is tracked in
[module 13](../../plans/modules/13-affected-refinement.aps.md).

Editing `crates/core/src/lib.rs` affects `core:check` (its own input file)
and `cli:check` (through `^rustSources`, because `cli` depends on `core`).

## Nx 22

`--explain` does not exist on Nx 22. Use `nx show projects --affected` plus
`nx graph --affected` to see the set, and the input table above to work out
the cause. Nx 22 leaves Nx LTS around April 2027 (D-013).

## Proof

`pnpm e2e:generated` (CI job `generated-workspace`) generates a fresh Nx
workspace, edits a crate source file and then `Cargo.lock`, and asserts the
`--explain=stdout` reasons above.
