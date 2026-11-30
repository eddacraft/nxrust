import type { ExecutorContext } from "@nx/devkit";
import { logger } from "@nx/devkit";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../utils/cargo", () => ({ cargoCommand: vi.fn(async () => ({ success: true })) }));

import { cargoCommand } from "../../utils/cargo";
import releasePublishExecutor from "./executor";

function context(
  pinned?: string,
  extra: { configurationName?: string; configurations?: Record<string, object>; taskGraph?: object } = {},
): ExecutorContext {
  return {
    configurationName: extra.configurationName,
    taskGraph: extra.taskGraph,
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
              configurations: extra.configurations,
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

  it("checks a package pinned by the active configuration", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const ctx = context("engine", {
      configurationName: "alt",
      configurations: { alt: { package: "engine_alt" } },
    });

    expect((await releasePublishExecutor({ package: "engine_alt" }, ctx)).success).toBe(true);
    expect((await releasePublishExecutor({ package: "engine" }, ctx)).success).toBe(false);
    expect(String(error.mock.calls[0][0])).toContain("crate `engine_alt`");
  });
});

describe("releasePublishExecutor dry-run interlock", () => {
  afterEach(() => vi.clearAllMocks());

  const graphWith = (overrides: Record<string, unknown>) => ({
    roots: ["web:nx-release-publish"],
    dependencies: {},
    tasks: {
      "web:nx-release-publish": { id: "web:nx-release-publish", overrides },
      "engine:nx-release-publish": { id: "engine:nx-release-publish", overrides: {} },
    },
  });

  it("forces --dry-run when another task in the run is a dry run (e.g. an @nx/js npm publish root)", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);

    await releasePublishExecutor(
      { package: "engine" },
      context("engine", { taskGraph: graphWith({ dryRun: true }) }),
    );

    expect(cargoCommand).toHaveBeenCalledWith("publish", "-p", "engine", "--dry-run");
    expect(String(warn.mock.calls[0][0])).toContain("dry run");
  });

  it("recognises the kebab-case override too", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    await releasePublishExecutor(
      { package: "engine" },
      context("engine", { taskGraph: graphWith({ "dry-run": true }) }),
    );

    expect(cargoCommand).toHaveBeenCalledWith("publish", "-p", "engine", "--dry-run");
  });

  it("honours NX_DRY_RUN=true (set by nx release publish --dry-run)", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    vi.stubEnv("NX_DRY_RUN", "true");
    try {
      await releasePublishExecutor({ package: "engine" }, context("engine"));
    } finally {
      vi.unstubAllEnvs();
    }

    expect(cargoCommand).toHaveBeenCalledWith("publish", "-p", "engine", "--dry-run");
  });

  it("publishes for real only when no task in the run is a dry run", async () => {
    await releasePublishExecutor({ package: "engine" }, context("engine", { taskGraph: graphWith({}) }));

    expect(cargoCommand).toHaveBeenCalledWith("publish", "-p", "engine");
  });
});
