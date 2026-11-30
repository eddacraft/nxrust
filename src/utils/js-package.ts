import { logger } from "@nx/devkit";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Decide whether a crate root is also a JS package that Nx turns into a
 * project (WN-003 / D-WN5). It mirrors the rule Nx's own `package.json`
 * inference applies (`nx/core/package-json`), so nxrust only yields the
 * contested target names when a JS project really shares the root:
 *
 * - never for the workspace root (`.`): every Nx workspace has a root
 *   `package.json`, and a single crate at the root must keep its names;
 * - the crate root must hold a `package.json`;
 * - that file must be matched by the package-manager workspace globs
 *   (pnpm-workspace.yaml / package.json `workspaces`), sit next to a
 *   `project.json`, or `NX_INFER_ALL_PACKAGE_JSONS=true` must be set.
 *
 * A stray `package.json` (tooling config, not in the workspaces) creates no
 * JS project, so the crate keeps the standard `build` / `test` / `lint`.
 */
export type JsPackageDetector = (projectRoot: string) => boolean;

type WorkspacesMatcher = (packageJsonPath: string) => boolean;

interface NxPackageJsonHelpers {
  buildPackageJsonPatterns(workspaceRoot: string, readJson: (path: string) => unknown): unknown;
  buildPackageJsonWorkspacesMatcher(patterns: unknown): WorkspacesMatcher;
}

/**
 * Nx's workspace-glob matcher, loaded from the public `nx/src/plugins/package-json`
 * export (present on Nx 22, 23 and 24). `null` when unavailable.
 */
function requireNxPackageJsonHelpers(workspaceRoot: string): Partial<NxPackageJsonHelpers> {
  const specifier = "nx/src/plugins/package-json";
  try {
    // Prefer the workspace's own `nx` (the one actually inferring projects), so
    // strict layouts (pnpm hoist=false, Yarn PnP) that hide it from the plugin
    // still resolve it.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require(require.resolve(specifier, { paths: [workspaceRoot] }));
  } catch {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require(specifier);
  }
}

let warnedMatcherUnavailable = false;

function loadWorkspacesMatcher(workspaceRoot: string): WorkspacesMatcher | null {
  try {
    const helpers = requireNxPackageJsonHelpers(workspaceRoot);
    if (
      typeof helpers.buildPackageJsonPatterns !== "function" ||
      typeof helpers.buildPackageJsonWorkspacesMatcher !== "function"
    ) {
      throw new Error("nx package.json matcher API not found");
    }
    const readJson = (path: string): unknown => {
      try {
        return JSON.parse(readFileSync(join(workspaceRoot, path), "utf8"));
      } catch {
        return {};
      }
    };
    const patterns = helpers.buildPackageJsonPatterns(workspaceRoot, readJson);
    return helpers.buildPackageJsonWorkspacesMatcher(patterns);
  } catch {
    if (!warnedMatcherUnavailable) {
      warnedMatcherUnavailable = true;
      logger.warn(
        "nxrust:js-package-detection-unavailable: could not load Nx's package.json workspace matcher; " +
          "crates whose root is also a workspace JS package keep the standard build/test/lint names. " +
          "Add a project.json next to the package.json, or set NX_INFER_ALL_PACKAGE_JSONS=true.",
      );
    }
    return null;
  }
}

export function createJsPackageDetector(workspaceRoot: string): JsPackageDetector {
  const inferAll = process.env.NX_INFER_ALL_PACKAGE_JSONS === "true";
  let matcher: WorkspacesMatcher | null | undefined;

  return (projectRoot) => {
    if (projectRoot === "." || projectRoot === "") return false;
    const packageJsonPath = `${projectRoot}/package.json`;
    if (!existsSync(join(workspaceRoot, packageJsonPath))) return false;
    if (inferAll) return true;
    if (existsSync(join(workspaceRoot, projectRoot, "project.json"))) return true;
    if (matcher === undefined) matcher = loadWorkspacesMatcher(workspaceRoot);
    // Without Nx's matcher (should not happen on a supported Nx) be
    // conservative: keep the standard names rather than hide cargo targets.
    return matcher ? matcher(packageJsonPath) : false;
  };
}

/**
 * The Nx project name of a JS-backed crate root: what Nx names the merged
 * project. A `project.json` `name` wins, otherwise the `package.json` `name`
 * (Nx's package.json inference). `undefined` when neither is readable.
 */
export function readJsProjectName(workspaceRoot: string, projectRoot: string): string | undefined {
  for (const file of ["project.json", "package.json"]) {
    try {
      const name = (JSON.parse(readFileSync(join(workspaceRoot, projectRoot, file), "utf8")) as {
        name?: unknown;
      }).name;
      if (typeof name === "string" && name.length > 0) return name;
    } catch {
      // missing or unparsable: try the next source
    }
  }
  return undefined;
}
