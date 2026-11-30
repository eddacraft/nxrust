<!-- APS Module: 17-nx-compatibility -->
<!-- Status: In Progress -->

# Nx compatibility

Keep nxrust on the current stable Nx major and prove every Nx major in the
published peer range, so consumers can upgrade Nx without waiting on the
plugin (D-013).

| ID       | Owner     | Status                              |
| -------- | --------- | ----------------------------------- |
| NXCOMPAT | eddacraft | In Progress (NXCOMPAT-001 in review) |

## Purpose

Nx ships a major roughly every four months and keeps the previous two majors
in LTS. A plugin pinned to one major blocks its consumers' Nx upgrades, which
is the exact failure that made `@monodon/rust` unusable (index § Problem).
This module owns the support window, the compatibility proof, and the
adapter shims needed to span it.

## In Scope

- `@nx/devkit` peer range covering Nx current + LTS majors.
- Plugin entry-point shims across majors (`createNodes` / `createNodesV2`).
- CI proof per supported major (e2e smoke) and a freshly generated workspace
  at the current major.
- Plugin registration on `init` / `nx add` so a new workspace works without
  hand-editing `nx.json`.

## Out of Scope

- Nx `migrations.json` for nxrust's own config — no nxrust-owned config
  shape changed across Nx 22 → 24, so there is nothing to migrate yet. Add one
  the first time a generator/executor option or `nx.json` shape changes.
- Docs-site compatibility matrix (module 16); the README table is the
  interim source.

## Work Items

### NXCOMPAT-001 — Nx 24 modernisation

- **Status:** In review (PR on `feat/nx24-modernization`)
- **Dependencies:** none
- **Intent:** Move development to Nx 24.1.0 (current stable) and widen the
  peer range to Nx 22/23/24 without behaviour change.
- **Expected Outcome:**
  - devDependencies `nx` / `@nx/devkit` 24.1.0; e2e and cache-matrix fixtures
    locked to Nx 24.1.0.
  - Canonical `createNodes` export plus `createNodesV2` alias (Nx 22).
  - `DependencyType` from public `@nx/devkit`, not `nx/src/...` internals.
  - `init` registers the plugin in `nx.json#plugins` (opt-out via
    `addPlugin: false` / `NX_ADD_PLUGINS=false`).
  - CI: `typecheck` (incl. specs), `nx-compat` e2e matrix (22.7.12, 23.3.3),
    `generated-workspace` job (fresh `create-nx-workspace` at 24.1.0).
  - `engines.node` `^20.19.0 || >=22.12.0` (union of Nx's official Node
    matrix rows; source `astro-docs/.../technologies/node/introduction.mdoc`
    at tag 24.1.0); tested-vs-supported matrix in the README; CI `node-floor`.
  - Published declarations use structural createNodes types and are
    type-checked against each tested `@nx/devkit` (Nx 22 lacks `CreateNodes`).
- **Validation:** `pnpm typecheck && pnpm build && pnpm test && pnpm e2e &&
pnpm cache-matrix && pnpm e2e:generated`;
  `NXRUST_E2E_NX_VERSION=22.7.12 pnpm e2e`; `NXRUST_E2E_NX_VERSION=23.3.3 pnpm e2e`.

### NXCOMPAT-002 — Drop Nx 22 at end of Nx LTS (Proposed)

- **Trigger:** Nx 22 leaves LTS (≈2027-04 per Nx's 18-month policy) or Nx 25
  ships.
- **Expected Outcome:** remove the `createNodesV2` alias and the 22 CI job,
  narrow the peer range, minor bump.

## Risks & Mitigations

| Risk                                                       | Impact | Likelihood | Mitigation                                                                  |
| ---------------------------------------------------------- | ------ | ---------- | --------------------------------------------------------------------------- |
| Published `.d.ts` drifts from a supported `@nx/devkit`     | low    | low        | Structural types + per-major declaration check in the e2e smoke.            |
| Declared Node floors regress                               | low    | low        | CI `node-floor`: Node 20.19.0 × Nx 22.7.12; Node 22.12.0 × Nx 22.7.12/23.3.3/24.1.0. |
| Nx's official Node matrix has no 24.x row (docs source at tag 24.1.0) | low | low | Evidence: Nx 24.1.0's own CI runs Node 22/24/26 and Nx drops Node only in majors; recheck the matrix when Nx adds the row. |
| An Nx minor inside a supported major breaks inference      | medium | low        | Compat matrix pins exact versions; bump them with each Nx upgrade.          |
| `projects: 'dependencies'` legacy dependsOn rejected by Nx 24 | low    | low        | Cross-language seam still recognises and strips it on every major.          |
