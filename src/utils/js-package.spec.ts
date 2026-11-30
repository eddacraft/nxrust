import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJsPackageDetector, readJsProjectName } from "./js-package";

describe("createJsPackageDetector (D-WN5)", () => {
  let ws: string;

  function write(path: string, content: unknown) {
    const full = join(ws, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
  }

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), "nxrust-js-package-"));
    write("package.json", { name: "@ws/source", private: true });
    write("crates/binding/Cargo.toml", "");
    write("crates/plain/Cargo.toml", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(ws, { recursive: true, force: true });
  });

  it("never treats the workspace root crate as a JS package (root package.json is the workspace's)", () => {
    write("pnpm-workspace.yaml", 'packages:\n  - "."\n');
    expect(createJsPackageDetector(ws)(".")).toBe(false);
  });

  it("requires a package.json at the crate root", () => {
    write("pnpm-workspace.yaml", 'packages:\n  - "crates/*"\n');
    expect(createJsPackageDetector(ws)("crates/plain")).toBe(false);
  });

  it("is true when the crate's package.json is inside the pnpm workspaces", () => {
    write("pnpm-workspace.yaml", 'packages:\n  - "crates/*"\n');
    write("crates/binding/package.json", { name: "@ws/binding" });
    expect(createJsPackageDetector(ws)("crates/binding")).toBe(true);
  });

  it("is true for npm/yarn `workspaces` in the root package.json", () => {
    write("package.json", { name: "@ws/source", private: true, workspaces: ["crates/*"] });
    write("crates/binding/package.json", { name: "@ws/binding" });
    expect(createJsPackageDetector(ws)("crates/binding")).toBe(true);
  });

  it("is false for a stray package.json outside the workspaces (no JS project is inferred)", () => {
    write("pnpm-workspace.yaml", 'packages:\n  - "packages/*"\n');
    write("crates/binding/package.json", { name: "tooling-only" });
    expect(createJsPackageDetector(ws)("crates/binding")).toBe(false);
  });

  it("is true when a project.json sits next to the package.json", () => {
    write("pnpm-workspace.yaml", 'packages:\n  - "packages/*"\n');
    write("crates/binding/package.json", { name: "@ws/binding" });
    write("crates/binding/project.json", { name: "binding" });
    expect(createJsPackageDetector(ws)("crates/binding")).toBe(true);
  });

  it("honours NX_INFER_ALL_PACKAGE_JSONS=true", () => {
    vi.stubEnv("NX_INFER_ALL_PACKAGE_JSONS", "true");
    write("crates/binding/package.json", { name: "@ws/binding" });
    expect(createJsPackageDetector(ws)("crates/binding")).toBe(true);
  });
});

describe("readJsProjectName", () => {
  let ws: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), "nxrust-js-name-"));
    mkdirSync(join(ws, "crates", "binding"), { recursive: true });
  });

  afterEach(() => rmSync(ws, { recursive: true, force: true }));

  it("uses the package.json name, as Nx's package.json inference does", () => {
    writeFileSync(join(ws, "crates/binding/package.json"), JSON.stringify({ name: "@ws/binding" }));
    expect(readJsProjectName(ws, "crates/binding")).toBe("@ws/binding");
  });

  it("prefers a project.json name", () => {
    writeFileSync(join(ws, "crates/binding/package.json"), JSON.stringify({ name: "@ws/binding" }));
    writeFileSync(join(ws, "crates/binding/project.json"), JSON.stringify({ name: "binding-js" }));
    expect(readJsProjectName(ws, "crates/binding")).toBe("binding-js");
  });

  it("is undefined when neither file names the project", () => {
    writeFileSync(join(ws, "crates/binding/package.json"), "{ not json");
    expect(readJsProjectName(ws, "crates/binding")).toBeUndefined();
  });
});
