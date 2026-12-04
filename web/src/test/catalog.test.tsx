import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CapabilityManifest, LessonPackManifest, PackagePreview } from "@learnt/protocol";
import gridPack from "../../../host/src/catalog/grid-pack.json";
import gridTool from "../../../host/src/catalog/grid-tool.json";
import { PackagePreviewCard } from "../catalog/Catalog.tsx";
import { parseRoute } from "../router.ts";

const pack = gridPack as LessonPackManifest;
const tool: CapabilityManifest = {
  ...gridTool,
  kind: "capability",
  schemaVersion: 1,
  permissions: ["read_activity", "run_engine"],
  engine: { kind: "npm-wasm", package: "@learnt/test-engine", version: "2.0.0", entry: "bin/engine.wasm" },
};
const preview: PackagePreview = {
  manifest: pack,
  dependencies: [{
    requirement: pack.requires[0]!,
    capability: tool,
    activities: ["Measure the diagonal"],
    status: "available",
  }],
  installedVersion: null,
  issues: [],
  token: "preview-token",
};

describe("catalog screens", () => {
  it("routes to the catalog and installed packages", () => {
    expect(parseRoute("#/catalog")).toEqual({ name: "catalog", installed: false });
    expect(parseRoute("#/catalog/installed")).toEqual({ name: "catalog", installed: true });
  });

  it("shows whose pack it is, the executable's permissions, engine, source and install action", () => {
    const html = renderToStaticMarkup(<PackagePreviewCard manifest={pack} preview={preview}
      busy={false} failure={null} download="/download" install={() => {}} />);
    expect(html).toContain("By learnt examples");
    expect(html).toContain("Content only");
    expect(html).toContain("Read the activity’s position and content");
    expect(html).toContain("Run its declared engine on the host");
    expect(html).toContain("@learnt/test-engine@2.0.0");
    expect(html).toContain("Executable capability");
    expect(html).toContain("Install pack and required tools");
    expect(html).toContain("Source credits");
    expect(html).toContain('href="/download"');
  });

  it("keeps the preview and previous version visible after a failed update", () => {
    const html = renderToStaticMarkup(<PackagePreviewCard manifest={pack} preview={{ ...preview, installedVersion: "0.9.0" }}
      busy={false} failure={{ message: "Measure the diagonal is blocked.", uncertain: false }} install={() => {}} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Installation failed");
    expect(html).toContain("Installed version 0.9.0 is still in your library.");
    expect(html).toContain("Measure the diagonal");
    expect(html).toContain("Required capabilities");
  });

  it("keeps lesson materials readable from the installed library", () => {
    const html = renderToStaticMarkup(<PackagePreviewCard manifest={pack} busy={false} failure={null} />);
    expect(html).toContain("How far apart are they?");
    expect(html).toContain(pack.activities[0]!.diagram!.description);
    expect(html).toContain(pack.activities[0]!.explanation);
    expect(html).toContain(pack.sources[0]!.title);
    expect(html).not.toContain("Install pack");
  });
});
