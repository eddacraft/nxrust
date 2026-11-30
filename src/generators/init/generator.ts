import {
  formatFiles,
  logger,
  readNxJson,
  updateNxJson,
  writeJson,
  type NxJsonConfiguration,
  type Tree,
} from "@nx/devkit";
import { RUST_SOURCES_PATTERNS, RUST_WORKSPACE_PATTERNS } from "../../utils/cache-inputs";

export interface InitGeneratorSchema {
  skipFormat?: boolean;
  /**
   * Register `@eddacraft/nxrust` in `nx.json#plugins` so crates are inferred.
   * Defaults to true, unless `NX_ADD_PLUGINS=false` or nx.json sets
   * `useInferencePlugins: false` (Nx's own convention).
   */
  addPlugin?: boolean;
}

export const PLUGIN_NAME = "@eddacraft/nxrust";

const DEFAULT_TOOLCHAIN = `[toolchain]
channel = "stable"
profile = "minimal"
components = ["rustfmt", "clippy"]
`;

const DEFAULT_WORKSPACE_CARGO_TOML = `[workspace]
resolver = "2"
members = []

[workspace.package]
edition = "2021"

[profile.release]
lto = true
codegen-units = 1
`;

/**
 * Write a Cargo workspace root if one doesn't exist yet, plus a
 * rust-toolchain.toml pinning a minimal toolchain. Safe to run multiple
 * times — it only writes missing files.
 */
export default async function initGenerator(
  tree: Tree,
  options: InitGeneratorSchema = {},
): Promise<void> {
  if (!tree.exists("Cargo.toml")) {
    tree.write("Cargo.toml", DEFAULT_WORKSPACE_CARGO_TOML);
    logger.info("Created Cargo.toml workspace root.");
  }

  if (!tree.exists("rust-toolchain.toml")) {
    tree.write("rust-toolchain.toml", DEFAULT_TOOLCHAIN);
    logger.info("Created rust-toolchain.toml.");
  }

  // Same default Nx itself uses for `nx add` / `nx init`: register inference
  // plugins unless NX_ADD_PLUGINS=false or nx.json opts out of inference.
  const addPlugin =
    options.addPlugin ??
    (process.env.NX_ADD_PLUGINS !== "false" && readNxJson(tree)?.useInferencePlugins !== false);
  updateNxJsonForRust(tree, { addPlugin });

  if (!options.skipFormat) {
    await formatFiles(tree);
  }
}

function updateNxJsonForRust(tree: Tree, { addPlugin }: { addPlugin: boolean }): void {
  // `readNxJson` parses nx.json as JSONC, so a consumer's documented comments
  // don't throw the way raw `JSON.parse` would.
  const nxJson: NxJsonConfiguration = readNxJson(tree) ?? {};
  const namedInputs = nxJson.namedInputs ?? {};

  // Evaluate every merge before combining so none is short-circuited.
  const changedSources = mergeNamedInput(namedInputs, "rustSources", RUST_SOURCES_PATTERNS);
  const changedWorkspace = mergeNamedInput(namedInputs, "rustWorkspace", RUST_WORKSPACE_PATTERNS);
  const changedPlugins = addPlugin && registerPlugin(nxJson);

  // Leave nx.json (and its formatting/comments) untouched when nothing merged.
  if (!changedSources && !changedWorkspace && !changedPlugins) return;

  nxJson.namedInputs = namedInputs;
  // `updateNxJson` no-ops when nx.json is absent, so create it explicitly in
  // that case (real Nx workspaces always have one; bare trees may not).
  if (tree.exists("nx.json")) {
    updateNxJson(tree, nxJson);
  } else {
    writeJson(tree, "nx.json", nxJson);
  }
}

/**
 * Add the plugin to `nx.json#plugins` unless it is already registered, in
 * either the string form or the `{ plugin, options }` object form. Without
 * this entry Nx never calls `createNodes`, so `nx add @eddacraft/nxrust`
 * would otherwise leave a workspace with no inferred Rust projects.
 */
function registerPlugin(nxJson: NxJsonConfiguration): boolean {
  const plugins = nxJson.plugins ?? [];
  const registered = plugins.some((entry) =>
    typeof entry === "string" ? entry === PLUGIN_NAME : entry.plugin === PLUGIN_NAME,
  );
  if (registered) return false;
  nxJson.plugins = [...plugins, PLUGIN_NAME];
  return true;
}

function mergeNamedInput(
  namedInputs: NonNullable<NxJsonConfiguration["namedInputs"]>,
  name: "rustSources" | "rustWorkspace",
  patterns: string[],
): boolean {
  const existing = namedInputs[name];
  if (existing === undefined) {
    namedInputs[name] = [...patterns];
    return true;
  }

  if (Array.isArray(existing) && existing.every((item) => typeof item === "string")) {
    let changed = false;
    for (const pattern of patterns) {
      if (!existing.includes(pattern)) {
        existing.push(pattern);
        changed = true;
      }
    }
    return changed;
  }

  logger.warn(
    `nxrust:named-inputs-divergence: nx.json namedInputs.${name} differs from nxrust's cache contract; leaving the consumer value unchanged.`,
  );
  return false;
}
