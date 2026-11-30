import type { ExecutorContext } from "@nx/devkit";
import { logger } from "@nx/devkit";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../utils/cargo", () => ({ cargoCommand: vi.fn(async () => ({ success: true })) }));

import { cargoCommand } from "../../utils/cargo";
import releasePublishExecutor from "./executor";

function context(pinned?: string): ExecutorContext {
  return {
    root: "/ws",
    cwd: "/ws",
    isVerbose: false,
    projectName: "engine",
    targetName: "nx-release-publish",
    projectsConfigurations: {
      version: 2,
      projects: {
        engine: {
          root: "crates/engine",
          targets: {
            "nx-release-publish": {
              executor: "@eddacraft/nxrust:release-publish",
              options: pinned === undefined ? {} : { package: pinned },
            },
          },
        },
      },
    },
  } as unknown as ExecutorContext;
}

describe("releasePublishExecutor package pin (D-WN6)", () => {
  afterEach(() => vi.clearAllMocks());

  it("publishes the pinned crate, forwarding --dry-run", async () => {
    const result = await releasePublishExecutor({ package: "engine", dryRun: true }, context("engine"));

    expect(result.success).toBe(true);
    expect(cargoCommand).toHaveBeenCalledWith("publish", "-p", "engine", "--dry-run");
  });

  it("rejects a --package override that differs from the pinned crate, without running cargo", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);

    const result = await releasePublishExecutor({ package: "cli", dryRun: true }, context("engine"));

    expect(result.success).toBe(false);
    expect(cargoCommand).not.toHaveBeenCalled();
    expect(String(error.mock.calls[0][0])).toContain("does not match this target's crate `engine`");
  });

  it("still accepts an explicit package when the target pins none (hand-written project.json)", async () => {
    const result = await releasePublishExecutor({ package: "cli" }, context());

    expect(result.success).toBe(true);
    expect(cargoCommand).toHaveBeenCalledWith("publish", "-p", "cli");
  });
});
