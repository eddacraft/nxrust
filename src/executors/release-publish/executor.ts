import { logger, type ExecutorContext } from "@nx/devkit";
import { cargoCommand } from "../../utils/cargo";
import { formatDiagnostic } from "../../utils/diagnostics";

export interface ReleasePublishExecutorSchema {
  toolchain?: string;
  package?: string;
  registry?: string;
  token?: string;
  allowDirty?: boolean;
  dryRun?: boolean;
  noVerify?: boolean;
  args?: string | string[];
}

/**
 * Wraps `cargo publish`. Designed to be invoked via `nx release publish`
 * rather than directly, which is why it lives under `release-publish` and is
 * marked `hidden: true` in executors.json.
 */
export default async function releasePublishExecutor(
  options: ReleasePublishExecutorSchema,
  context: ExecutorContext,
): Promise<{ success: boolean }> {
  // Inferred publish targets pin the crate (`options.package`). Cargo publish
  // dependency tasks receive the caller's CLI params (`params: "forward"`,
  // D-WN6) so `--dryRun` reaches them; a forwarded `--package` must not
  // silently retarget every dependency task at one crate.
  const pinned = (
    context.projectsConfigurations?.projects?.[context.projectName ?? ""]?.targets?.[
      context.targetName ?? ""
    ]?.options as { package?: unknown } | undefined
  )?.package;
  if (typeof pinned === "string" && options.package !== undefined && options.package !== pinned) {
    logger.error(
      formatDiagnostic({
        what: `release-publish: \`package\` override \`${options.package}\` does not match this target's crate \`${pinned}\``,
        why: "the cargo package is pinned per target, and a --package override is forwarded to every dependency publish task",
        fix: `drop --package and run the target of the crate you want (e.g. \`nx run <project>:nx-release-publish\`)`,
      }),
    );
    return { success: false };
  }

  const argv: string[] = [];

  if (options.toolchain && options.toolchain !== "stable") {
    argv.push(`+${options.toolchain}`);
  }

  argv.push("publish");

  const pkg = options.package ?? context.projectName;
  if (pkg) argv.push("-p", pkg);

  if (options.registry) argv.push("--registry", options.registry);
  if (options.token) {
    logger.warn(
      "release-publish: using inline `token` option leaks the secret into process listings; " +
        "prefer the CARGO_REGISTRY_TOKEN environment variable.",
    );
    argv.push("--token", options.token);
  }
  if (options.allowDirty) argv.push("--allow-dirty");
  if (options.dryRun) argv.push("--dry-run");
  if (options.noVerify) argv.push("--no-verify");

  if (options.args !== undefined) {
    if (Array.isArray(options.args)) {
      for (const a of options.args) argv.push(String(a));
    } else {
      argv.push(String(options.args));
    }
  }

  return cargoCommand(...argv);
}
