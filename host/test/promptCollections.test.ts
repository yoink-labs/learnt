import { describe, expect, it } from "vitest";
import { MAX_PROMPT_SHARE_BYTES, type PromptCollectionManifest } from "@learnt/protocol";
import catalog from "../../catalog/index.json";
import { cid, startHost, tempDir } from "./harness.ts";
import { parseInstallPackage, parsePackageManifest } from "../src/packageProtocol.ts";
import { releaseIssues } from "../src/packageRelease.ts";

const collection = catalog.promptCollections[0] as PromptCollectionManifest;

describe("curated prompt collections", () => {
  it("validates the published collection and its declared digest", () => {
    expect(parsePackageManifest(collection)).toEqual(collection);
    expect(releaseIssues(collection)).toEqual([]);
    expect(releaseIssues({ ...collection, prompts: [{ title: "Changed", text: "Changed after publication" }] }))
      .toEqual([expect.stringContaining("failed content verification")]);
  });

  it("rejects permissions, executable fields, and data the prompt library cannot import", () => {
    const oversizedPrompts = Array.from({ length: 8 }, (_, i) => ({ title: `Prompt ${i}`, text: "漢".repeat(12_000) }));
    for (const [patch, reason] of [
      [{ permissions: ["run_engine"] }, "permissions"],
      [{ tool: "chess" }, "unexpected field"],
      [{ prompts: [{ title: "Empty", text: " " }] }, "Enter instructions"],
      [{ prompts: [{ title: "Broken", text: "a\ud800b" }] }, "valid Unicode"],
      [{ prompts: oversizedPrompts }, "250 KB"],
    ] as const) {
      expect(() => parsePackageManifest({ ...collection, ...patch })).toThrow(reason);
    }
  });

  it("accepts exactly 250,000 serialized UTF-8 bytes, including supplementary characters", () => {
    const prompts = Array.from({ length: 6 }, () => ({ title: "Coach", text: "🎓".repeat(10_000) }));
    prompts.push({ title: "Extra", text: "" });
    const remaining = MAX_PROMPT_SHARE_BYTES - Buffer.byteLength(JSON.stringify({ prompts }));
    prompts.at(-1)!.text = "x".repeat(remaining);
    expect(parsePackageManifest({ ...collection, prompts })).toMatchObject({ prompts });
    prompts.at(-1)!.text += "x";
    expect(() => parsePackageManifest({ ...collection, prompts })).toThrow("250 KB");
  });

  it("rejects collection releases on the package install path", () => {
    expect(() => parseInstallPackage({
      kind: "package.install",
      commandId: "attempt",
      previewToken: "0".repeat(64),
      source: { type: "catalog", kind: collection.kind, id: collection.id, version: collection.version },
    })).toThrow("source.kind");
  });

  it("keeps Chess behind host capability checks after a collection prompt becomes active", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const prompt = { ...collection.prompts[0]!, id: cid() };
    const settings = "/api/v1/settings";
    const { sequence } = (await host.get(settings)).json();
    const imported = await host.post(settings + "/commands", {
      kind: "prompt.import", commandId: cid(), expectedSequence: sequence, prompts: [prompt],
    });
    expect(imported.status, imported.text).toBe(200);
    const selected = await host.post(settings + "/commands", {
      kind: "prompt.default", commandId: cid(), expectedSequence: imported.json().sequence, id: prompt.id,
    });
    expect(selected.status, selected.text).toBe(200);
    const effective = await host.get(settings + `/instructions?lesson=${lesson}`);
    expect(effective.json().parts).toContainEqual(expect.objectContaining({ title: prompt.title, text: prompt.text }));
    const board = await host.post(`/api/v1/lessons/${lesson}/commands`, {
      kind: "object.create", commandId: cid(), chessSource: { format: "standard" },
      object: { kind: "chess", x: 12, y: 54, width: 550, height: 400 },
    });
    expect(board.json().error.code).toBe("package_dependency_unavailable");
  });
});
