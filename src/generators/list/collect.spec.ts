import type { ProjectGraph, ProjectGraphProjectNode } from "@nx/devkit";
import { describe, expect, it } from "vitest";
import { collectCrateList } from "./collect";

type Targets = NonNullable<ProjectGraphProjectNode["data"]["targets"]>;

function crate(
  name: string,
  opts: { pkg?: string; bin?: boolean; publish?: boolean; tags?: string[] } = {},
): ProjectGraphProjectNode {
  const pkgOpts = { package: opts.pkg ?? name };
  const targets: Targets = {
    build: { executor: "@eddacraft/nxrust:build", options: pkgOpts },
    check: { executor: "@eddacraft/nxrust:check", options: pkgOpts },
    test: { executor: "@eddacraft/nxrust:test", options: pkgOpts },
  };
  if (opts.bin) targets.run = { executor: "@eddacraft/nxrust:run", options: pkgOpts };
  if (opts.publish) {
    targets["nx-release-publish"] = {
      executor: "@eddacraft/nxrust:release-publish",
      options: pkgOpts,
    };
  }
  return {
    name,
    type: opts.bin ? "app" : "lib",
    data: {
      root: `crates/${opts.pkg ?? name}`,
      projectType: opts.bin ? "application" : "library",
      ...(opts.tags ? { tags: opts.tags } : {}),
      targets,
    },
  };
}

function jsProject(name: string): ProjectGraphProjectNode {
  return {
    name,
    type: "lib",
    data: { root: `packages/${name}`, targets: { test: { executor: "@nx/vite:test" } } },
  };
}

function graph(
  nodes: ProjectGraphProjectNode[],
  deps: Record<string, string[]> = {},
  externals: string[] = [],
): ProjectGraph {
  return {
    nodes: Object.fromEntries(nodes.map((n) => [n.name, n])),
    dependencies: Object.fromEntries(
      nodes.map((n) => [
        n.name,
        (deps[n.name] ?? []).map((target) => ({ source: n.name, target, type: "static" })),
      ]),
    ),
    externalNodes: Object.fromEntries(
      externals.map((name) => [name, { name, type: "cargo", data: { packageName: name.slice(6), version: "1.0.0" } }]),
    ),
  } as unknown as ProjectGraph;
}

describe("collectCrateList", () => {
  it("lists only inferred Rust crates, alphabetised, with their nxrust targets", () => {
    const list = collectCrateList(graph([crate("engine"), jsProject("web"), crate("app", { bin: true })]));

    expect(list.map((c) => c.project)).toEqual(["app", "engine"]);
    const app = list[0];
    expect(app).toMatchObject({
      project: "app",
      cargoPackage: "app",
      root: "crates/app",
      kind: "binary",
      publishable: false,
      tags: [],
    });
    expect(app.targets).toEqual(["build", "check", "run", "test"]);
    expect(list[1].kind).toBe("library");
  });

  it("surfaces the cargo package name when Nx renamed the project (napi-rs binding)", () => {
    const list = collectCrateList(graph([crate("@scope/engine-node", { pkg: "engine_node" })]));

    expect(list[0]).toMatchObject({
      project: "@scope/engine-node",
      cargoPackage: "engine_node",
      backsJsPackage: false,
    });
  });

  it("keeps npm edges of a JS-backed crate out of the external crate list", () => {
    const g = graph([crate("@scope/engine-node", { pkg: "engine_node" })], {
      "@scope/engine-node": ["cargo:napi", "npm:@napi-rs/cli"],
    }, ["cargo:napi"]);
    (g.externalNodes as Record<string, unknown>)["npm:@napi-rs/cli"] = {
      name: "npm:@napi-rs/cli",
      type: "npm",
      data: { packageName: "@napi-rs/cli", version: "3.0.0" },
    };

    const [entry] = collectCrateList(g);
    expect(entry.externalDependencies).toEqual(["napi"]);
    expect(entry.otherDependencies).toEqual(["npm:@napi-rs/cli"]);
  });

  it("derives kind from nxrust's run target, not a merged JS run script", () => {
    const node = crate("@scope/engine-node", { pkg: "engine_node" });
    node.data.targets!.run = { executor: "nx:run-script", options: { script: "run" } };
    node.data.projectType = "application";

    expect(collectCrateList(graph([node]))[0].kind).toBe("library");
  });

  it("reports a JS-backed crate with cargo-release-publish as publishable (D-WN6)", () => {
    const node = crate("@scope/engine-node", { pkg: "engine_node" });
    node.data.targets!["cargo-release-publish"] = {
      executor: "@eddacraft/nxrust:release-publish",
      options: { package: "engine_node" },
    };
    node.data.targets!["nx-release-publish"] = { executor: "@nx/js:release-publish" };

    expect(collectCrateList(graph([node]))[0].publishable).toBe(true);
  });

  it("flags crates that back a JS package (WN-003 project metadata)", () => {
    const node = crate("@scope/engine-node", { pkg: "engine_node" });
    node.data.metadata = { nxrust: { cargoPackage: "engine_node", backsJsPackage: true } } as never;

    expect(collectCrateList(graph([node]))[0].backsJsPackage).toBe(true);
  });

  it("splits workspace crate dependencies from external cargo dependencies", () => {
    const list = collectCrateList(
      graph(
        [crate("app", { bin: true }), crate("engine"), jsProject("web")],
        { app: ["engine", "cargo:serde", "web"], engine: ["cargo:anyhow"] },
        ["cargo:serde", "cargo:anyhow"],
      ),
    );

    const app = list.find((c) => c.project === "app");
    expect(app?.workspaceDependencies).toEqual(["engine"]);
    expect(app?.externalDependencies).toEqual(["serde"]);
    expect(app?.otherDependencies).toEqual(["web"]);
  });

  it("reports publishable crates and tags", () => {
    const list = collectCrateList(graph([crate("engine", { publish: true, tags: ["scope:core"] })]));

    expect(list[0]).toMatchObject({ publishable: true, tags: ["scope:core"] });
    expect(list[0].targets).toContain("nx-release-publish");
  });

  it("filters to one project, and returns [] when nothing matches", () => {
    const g = graph([crate("engine"), crate("app")]);

    expect(collectCrateList(g, { project: "engine" }).map((c) => c.project)).toEqual(["engine"]);
    expect(collectCrateList(g, { project: "missing" })).toEqual([]);
    const renamed = graph([crate("@scope/engine-node", { pkg: "engine_node" })]);
    expect(collectCrateList(renamed, { project: "engine_node" }).map((c) => c.project)).toEqual([
      "@scope/engine-node",
    ]);
    expect(collectCrateList(graph([jsProject("web")]))).toEqual([]);
  });
});
