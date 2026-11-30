import type { ProjectGraphProjectNode, TargetConfiguration } from "@nx/devkit";

export const NXRUST_EXECUTOR_PREFIX = "@eddacraft/nxrust:";

/** True when a target runs one of nxrust's cargo executors. */
export function isNxRustTarget(target: TargetConfiguration | undefined): boolean {
  return typeof target?.executor === "string" && target.executor.startsWith(NXRUST_EXECUTOR_PREFIX);
}

/** A project is an inferred Rust crate when any of its targets runs an nxrust executor. */
export function isRustProject(node: ProjectGraphProjectNode | undefined): boolean {
  return Object.values(node?.data?.targets ?? {}).some(isNxRustTarget);
}
