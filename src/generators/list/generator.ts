import { createProjectGraphAsync, logger, type ProjectGraph, type Tree } from "@nx/devkit";
import { collectCrateList, type CrateListEntry } from "./collect";

export interface ListGeneratorSchema {
  /** Restrict the listing to a single project by name. */
  project?: string;
  /** Emit structured JSON instead of the human-readable layout. */
  json?: boolean;
  /** Inject a pre-resolved graph instead of calling Nx (used by tests). */
  projectGraph?: ProjectGraph;
}

/**
 * `nxrust list` — enumerate the inferred Rust crates: Nx project vs cargo
 * package name, kind, tags, nxrust targets, publishability, and crate-level
 * dependencies (workspace crates vs external cargo crates). Read-only, safe in
 * CI. Replaces shelling `nx show projects --withTarget=check` (LIST-001, Anvil
 * ISS-004 #5). Ships as a generator for the same reason `doctor` and
 * `cache-report` do: it is the Nx entry point with project-graph access.
 */
export default async function listGenerator(
  _tree: Tree,
  options: ListGeneratorSchema = {},
): Promise<void> {
  const graph = options.projectGraph ?? (await createProjectGraphAsync());
  const crates = collectCrateList(graph, { project: options.project });

  if (options.json) {
    logger.info(JSON.stringify(crates, null, 2));
    return;
  }

  if (crates.length === 0) {
    const scope = options.project ? ` for project \`${options.project}\`` : "";
    logger.info(`[nxrust] list: no inferred Rust crates found${scope}.`);
    return;
  }

  for (const line of formatList(crates)) logger.info(line);
}

export function formatList(crates: CrateListEntry[]): string[] {
  const lines = [`[nxrust] list: ${crates.length} Rust crate(s)`];
  for (const crate of crates) {
    const pkg = crate.cargoPackage === crate.project ? "" : ` [cargo: ${crate.cargoPackage}]`;
    const backing = crate.backsJsPackage ? ", backs JS package" : "";
    lines.push(`  ${crate.project}${pkg} (${crate.kind}${backing}) ${crate.root}`);
    lines.push(`    targets: ${list(crate.targets)}`);
    if (crate.tags.length > 0) lines.push(`    tags: ${crate.tags.join(", ")}`);
    lines.push(`    publishable: ${crate.publishable ? "yes" : "no"}`);
    lines.push(`    depends on crates: ${list(crate.workspaceDependencies)}`);
    lines.push(`    external crates: ${list(crate.externalDependencies)}`);
    if (crate.otherDependencies.length > 0) {
      lines.push(`    other projects: ${crate.otherDependencies.join(", ")}`);
    }
  }
  return lines;
}

function list(values: string[]): string {
  return values.length === 0 ? "(none)" : values.join(", ");
}
