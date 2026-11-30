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
function loadWorkspacesMatcher(workspaceRoot: string): WorkspacesMatcher | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const helpers = require("nx/src/plugins/package-json") as Partial<NxPackageJsonHelpers>;
    if (
      typeof helpers.buildPackageJsonPatterns !== "function" ||
      typeof helpers.buildPackageJsonWorkspacesMatcher !== "function"
    ) {
      return null;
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
