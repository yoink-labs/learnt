import { createHash } from "node:crypto";
import sharp from "sharp";
import type { LessonPackManifest, PackAsset } from "@learnt/protocol";

export async function referencedPack() {
  const diagrams = [
    { id: "shared-diagram", title: "Shared lever diagram", color: "#0f766e" },
    { id: "practice-diagram", title: "Practice sketch", color: "#b45309" },
    { id: "missing-diagram", title: "Worksheet page", color: "#6d28d9" },
    { id: "extra-diagram", title: "Extension sketch", color: "#be185d" },
  ];
  const assets = await Promise.all(diagrams.map(async ({ id, title, color }): Promise<PackAsset> => {
    const image = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="96" viewBox="0 0 320 96">
      <rect width="320" height="96" rx="8" fill="#edf3f3"/>
      <path d="M45 62 L270 30" stroke="${color}" stroke-width="8" stroke-linecap="round"/>
      <path d="M139 85 L158 49 L176 85 Z" fill="${color}"/>
      <circle cx="65" cy="39" r="14" fill="${color}"/>
      <path d="M246 56 v23 m-7 -7 7 7 7 -7" stroke="${color}" stroke-width="3" fill="none"/>
    </svg>`)).png().toBuffer();
    return { id, title, sourceIds: [`${id}-credit`], hash: createHash("sha256").update(image).digest("hex"),
      mime: "image/png", data: image.toString("base64") };
  }));
  const [shared, practice, missing, extra] = assets as [PackAsset, PackAsset, PackAsset, PackAsset];
  const pack: LessonPackManifest = {
    schemaVersion: 1, kind: "lesson-pack", id: "lever-lab", version: "1.0.0", author: "Example Teaching Studio",
    title: "Lever lab", description: "Use a lever to compare force and distance.", permissions: [], requires: [],
    activities: [
      { id: "find-fulcrum", title: "Find the fulcrum", prompt: "Point to the fulcrum of the lever.",
        explanation: "A fulcrum is the pivot point.", capabilities: [], sourceIds: ["guide"],
        assetIds: [shared.id, practice.id, missing.id] },
      { id: "compare-loads", title: "Compare two loads", prompt: "Which end of the lever needs less force?",
        explanation: "A longer lever arm needs less force.", capabilities: [], sourceIds: ["guide"], assetIds: [shared.id] },
      { id: "design-lever", title: "Design a lever", prompt: "Sketch another lever.",
        explanation: "Label the fulcrum, load, and effort.", capabilities: [], sourceIds: ["guide"], assetIds: [extra.id] },
    ],
    sources: [
      { id: "guide", title: "Lever teaching guide", author: "Example Teaching Studio" },
      ...diagrams.map(({ id, title }) => ({ id: `${id}-credit`, title: `${title} credit`, author: "Fixture Illustrator", license: "CC BY 4.0" })),
    ],
    assets,
  };
  return { pack, shared, practice, missing, extra };
}
