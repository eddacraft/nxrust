import { logger, type ProjectGraph } from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import listGenerator from "./generator";

function rustGraph(): ProjectGraph {
  const opts = { package: "engine" };
  return {
    nodes: {
      engine: {
        name: "engine",
        type: "lib",
        data: {
          root: "crates/engine",
          projectType: "library",
          targets: {
            build: { executor: "@eddacraft/nxrust:build", options: opts },
            check: { executor: "@eddacraft/nxrust:check", options: opts },
          },
        },
      },
    },
    dependencies: { engine: [] },
    externalNodes: {},
  } as unknown as ProjectGraph;
}

describe("listGenerator", () => {
  afterEach(() => vi.restoreAllMocks());

  it("prints each crate with its targets and never writes to the tree", async () => {
    const tree = createTreeWithEmptyWorkspace();
    const write = vi.spyOn(tree, "write");
    const info = vi.spyOn(logger, "info").mockImplementation(() => undefined);

    await listGenerator(tree, { projectGraph: rustGraph() });

    const output = info.mock.calls.map((call) => String(call[0])).join("\n");
    expect(output).toContain("engine (library) crates/engine");
    expect(output).toContain("targets: build, check");
    expect(write).not.toHaveBeenCalled();
  });

  it("emits parseable JSON with --json", async () => {
    const tree = createTreeWithEmptyWorkspace();
    const info = vi.spyOn(logger, "info").mockImplementation(() => undefined);

    await listGenerator(tree, { projectGraph: rustGraph(), json: true });

    const parsed = JSON.parse(String(info.mock.calls[0][0]));
    expect(parsed).toEqual([
      expect.objectContaining({ project: "engine", cargoPackage: "engine", targets: ["build", "check"] }),
    ]);
  });

  it("says so when no crates are inferred", async () => {
    const tree = createTreeWithEmptyWorkspace();
    const info = vi.spyOn(logger, "info").mockImplementation(() => undefined);
    const empty = { nodes: {}, dependencies: {}, externalNodes: {} } as unknown as ProjectGraph;

    await listGenerator(tree, { projectGraph: empty, project: "nope" });

    expect(String(info.mock.calls[0][0])).toContain("no inferred Rust crates found for project `nope`");
  });
});
