import type { ProjectGraph } from "@nx/devkit";
import { isNxRustTarget, isRustProject } from "../../utils/rust-project";

/**
 * Pure crate-listing collector (LIST-001, Anvil ISS-004 #5). Kept apart from the
 * generator so the shape is unit-testable against synthetic graphs.
 *
 * It reads straight off the project graph nxrust already inferred — it never
 * re-runs `cargo metadata` — so the listing always matches what `nx` itself
 * sees. Every listed crate is a Cargo workspace member: inference only emits
 * workspace members, never registry/git/out-of-tree packages.
 */

/** One inferred Rust crate. */
export interface CrateListEntry {
  /** Nx project name (may differ from the cargo package when another plugin renames it). */
  project: string;
  /** Cargo package name (`cargo -p <name>`), read from the pinned `package` option. */
  cargoPackage: string;
  root: string;
  /** `binary` when the crate has a `bin` target (nxrust infers `run`), otherwise `library`. */
  kind: "binary" | "library";
  tags: string[];
  /** nxrust-executor targets, alphabetised. */
  targets: string[];
  /**
   * Whether the crate is publishable to a cargo registry (not `publish = false`).
   * For a JS-backed crate that is via `cargo-release-publish`, not `nx release`.
   */
  publishable: boolean;
  /**
   * The crate root is also a JS package (napi-rs / wasm layout, WN-003): its
   * cargo build/test targets are `cargo-build` / `cargo-test`.
   */
  backsJsPackage: boolean;
  /** Other workspace Rust crates this crate depends on. */
  workspaceDependencies: string[];
  /** External cargo crates (registry/git) this crate depends on directly. */
  externalDependencies: string[];
  /** Other graph dependencies: non-Rust Nx projects and non-cargo (e.g. npm) packages. */
  otherDependencies: string[];
}

export interface CollectCrateListOptions {
  /** Restrict the listing to one crate, by Nx project name or cargo package name. */
  project?: string;
}

const CARGO_EXTERNAL_PREFIX = "cargo:";

export function collectCrateList(
  graph: ProjectGraph,
  options: CollectCrateListOptions = {},
): CrateListEntry[] {
  const entries: CrateListEntry[] = [];

  for (const [name, node] of Object.entries(graph.nodes)) {
    if (!isRustProject(node)) continue;

    const targets = node.data?.targets ?? {};
    const rustTargets = Object.keys(targets)
      .filter((target) => isNxRustTarget(targets[target]))
      .sort();
    const cargoPackage =
      rustTargets
        .map((target) => (targets[target]?.options as { package?: unknown } | undefined)?.package)
        .find((pkg): pkg is string => typeof pkg === "string") ?? name;
    // `--project` accepts either the Nx project name or the cargo package name.
    if (options.project && name !== options.project && cargoPackage !== options.project) continue;

    const workspaceDependencies: string[] = [];
    const externalDependencies: string[] = [];
    const otherDependencies: string[] = [];
    for (const dep of graph.dependencies?.[name] ?? []) {
      const external = graph.externalNodes?.[dep.target];
      if (external) {
        // A JS-backed crate (D-WN5) also carries the JS package's npm edges;
        // only cargo nodes are crates.
        if ((external.type as string) !== "cargo") {
          otherDependencies.push(dep.target);
          continue;
        }
        const pkg = (external.data as { packageName?: string } | undefined)?.packageName;
        externalDependencies.push(
          pkg ?? dep.target.replace(new RegExp(`^${CARGO_EXTERNAL_PREFIX}`), ""),
        );
      } else if (isRustProject(graph.nodes[dep.target])) {
        workspaceDependencies.push(dep.target);
      } else {
        otherDependencies.push(dep.target);
      }
    }

    entries.push({
      project: name,
      cargoPackage,
      root: node.data?.root ?? "",
      // nxrust infers `run` only for crates with a bin target; a merged JS
      // package's `run` script or projectType must not decide the crate kind.
      kind: isNxRustTarget(targets.run) ? "binary" : "library",
      tags: [...(node.data?.tags ?? [])],
      targets: rustTargets,
      // A JS-backed crate's cargo publish lives on `cargo-release-publish` (D-WN6).
      publishable:
        isNxRustTarget(targets["nx-release-publish"]) ||
        isNxRustTarget(targets["cargo-release-publish"]),
      backsJsPackage:
        (node.data?.metadata as { nxrust?: { backsJsPackage?: unknown } } | undefined)?.nxrust
          ?.backsJsPackage === true,
      workspaceDependencies: unique(workspaceDependencies),
      externalDependencies: unique(externalDependencies),
      otherDependencies: unique(otherDependencies),
    });
  }

  return entries.sort((a, b) => a.project.localeCompare(b.project));
}

function unique(values: string[]): string[] {
  return [...new Set(values)].sort();
}
