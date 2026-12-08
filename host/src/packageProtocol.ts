import {
  MAX_ASSET_CAPTION,
  MAX_PACK_FILE_BYTES,
  MAX_PROMPT_SHARE_BYTES,
  PACKAGE_SCHEMA_VERSION,
  type CapabilityManifest,
  type CatalogManifest,
  type InstalledPackSelection,
  type InstallPackageCommand,
  type LessonPackManifest,
  type LessonPackExportSelection,
  type PackageManifest,
  type PackageSource,
  type PackActivitySelection,
  type PackExportSelection,
  type UninstallCapabilityCommand,
} from "@learnt/protocol";
import { arr, InvalidPayload, lit, obj, objectIdCheck, optional, parse, pattern, promptContent, str, union, type Check } from "./protocol.ts";
import { compareVersions } from "./packageRelease.ts";
import { int } from "./protocol.ts";

const name = (max: number) => str({ min: 1, max, nonBlank: "must not be blank" });
const id = pattern(/^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$(?![\s\S])/, "a lowercase package or material ID");
const version = pattern(/^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$(?![\s\S])/, "a stable major.minor.patch version");
const packageName = pattern(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$(?![\s\S])/, "an npm package name");
const entry = pattern(/^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:[cm]?js|wasm)$(?![\s\S])/, "a package-relative JavaScript or WASM entry");
const permission = lit("read_activity", "run_engine");

const bounded = (check: Check, max: number): Check => (v, p) => str({ max })(v, p) ?? check(v, p);
const materialId = bounded(id, 96);
const idList = arr(materialId, { max: 32 });
const sha256 = pattern(/^[a-f0-9]{64}$(?![\s\S])/, "a SHA-256 checksum");
const httpsUrl: Check = (v, p) => {
  const error = str({ max: 2048 })(v, p);
  if (error) return error;
  const url = URL.parse(v as string);
  return url?.protocol === "https:" && !url.username && !url.password ? null : `${p}: expected an HTTPS source link`;
};

const hostBounds = obj({ minimum: version, before: version });
const compatibleHost: Check = (value, path) => {
  const error = hostBounds(value, path);
  if (error) return error;
  const { minimum, before } = value as NonNullable<PackageManifest["compatibleHost"]>;
  return compareVersions(minimum, before) < 0 ? null : `${path}: minimum must be below before`;
};

const summary = {
  schemaVersion: lit(PACKAGE_SCHEMA_VERSION),
  id: materialId,
  version,
  title: name(120),
  author: name(120),
  description: name(1200),
  compatibleHost: optional(compatibleHost),
  contentHash: optional(pattern(/^[a-f0-9]{64}$(?![\s\S])/, "a lowercase SHA-256 digest")),
};

const capability = obj({
  ...summary,
  kind: lit("capability"),
  permissions: arr(permission, { max: 2 }),
  tool: materialId,
  engine: optional(obj({
    kind: lit("npm", "npm-wasm"),
    package: bounded(packageName, 214),
    version,
    entry: bounded(entry, 240),
  })),
});

const creditFields = {
  title: name(200),
  author: name(120),
  url: optional(httpsUrl),
  license: optional(name(200)),
};

const lessonPack = obj({
  ...summary,
  kind: lit("lesson-pack"),
  permissions: arr(permission, { max: 0 }),
  requires: arr(obj({ id: materialId, minimumVersion: version }), { max: 32 }),
  activities: arr(obj({
    id: materialId,
    title: name(120),
    prompt: name(4000),
    explanation: name(8000),
    position: optional(obj({ format: materialId, value: name(4000) })),
    diagram: optional(obj({ description: name(500), rows: arr(name(140), { min: 1, max: 32 }) })),
    capabilities: idList,
    sourceIds: arr(materialId, { min: 1, max: 32 }),
    assetIds: optional(arr(materialId, { min: 1, max: 32 })),
    assetCaptions: optional(arr(obj({ assetId: materialId, caption: name(MAX_ASSET_CAPTION) }), { min: 1, max: 32 })),
  }), { min: 1, max: 64 }),
  assets: optional(arr(obj({
    id: materialId,
    title: name(200),
    caption: optional(name(MAX_ASSET_CAPTION)),
    sourceIds: arr(materialId, { min: 1, max: 32 }),
    hash: sha256,
    mime: lit("image/png", "image/jpeg", "image/webp"),
    data: optional(str({ max: MAX_PACK_FILE_BYTES })),
  }), { min: 1, max: 64 })),
  sources: arr(obj({
    id: materialId,
    ...creditFields,
  }), { min: 1, max: 64 }),
});

const promptCollection = obj({
  ...summary,
  kind: lit("prompt-collection"),
  permissions: arr(permission, { max: 0 }),
  prompts: arr(obj(promptContent), { min: 1, max: 100 }),
  suggestedActivities: optional(arr(name(400), { max: 32 })),
  requiresPacks: optional(arr(obj({ id: materialId, title: name(120), minimumVersion: version }), { max: 32 })),
});

const packageManifest = union("kind", { capability, "lesson-pack": lessonPack, "prompt-collection": promptCollection });
const fileSource = obj({ type: lit("file"), manifest: lessonPack });
const source = union("type", {
  catalog: obj({ type: lit("catalog"), kind: lit("capability", "lesson-pack", "prompt-collection"), id: materialId, version }),
  file: fileSource,
});
const installCommand = obj({
  kind: lit("package.install"),
  commandId: str({ min: 1, max: 128, nonBlank: "must not be blank" }),
  source: union("type", {
    catalog: obj({ type: lit("catalog"), kind: lit("capability", "lesson-pack"), id: materialId, version }),
    file: fileSource,
  }),
  previewToken: pattern(/^[a-f0-9]{64}$(?![\s\S])/, "a preview token"),
});

function unique(values: string[], path: string): Set<string> {
  const set = new Set(values);
  if (set.size !== values.length) throw new InvalidPayload(`${path}: duplicate entries`);
  return set;
}

function checkCapability(manifest: CapabilityManifest): void {
  unique(manifest.permissions, "manifest.permissions");
  if (manifest.permissions.includes("run_engine") !== Boolean(manifest.engine)) {
    throw new InvalidPayload("manifest.permissions: run_engine is required exactly when an engine is declared");
  }
  if (manifest.engine && (manifest.engine.kind === "npm-wasm") !== manifest.engine.entry.endsWith(".wasm")) {
    throw new InvalidPayload("manifest.engine.entry: file does not match the engine kind");
  }
}

function checkPack(manifest: LessonPackManifest): void {
  if (Buffer.byteLength(JSON.stringify(manifest)) > MAX_PACK_FILE_BYTES) {
    throw new InvalidPayload("manifest: lesson packs must be 512 KB or smaller");
  }
  const requirements = unique(manifest.requires.map((r) => r.id), "manifest.requires");
  const credits = unique(manifest.sources.map((credit) => credit.id), "manifest.sources");
  const assets = unique((manifest.assets ?? []).map((asset) => asset.id), "manifest.assets");
  unique((manifest.assets ?? []).map((asset) => asset.hash), "manifest.assets checksums");
  const referenced = new Set<string>();
  unique(manifest.activities.map((activity) => activity.id), "manifest.activities");
  for (const activity of manifest.activities) {
    for (const id of unique(activity.capabilities, `${activity.title} capabilities`)) {
      if (!requirements.has(id)) throw new InvalidPayload(`${activity.title}: undeclared capability "${id}"`);
    }
    for (const id of unique(activity.sourceIds, `${activity.title} credits`)) {
      if (!credits.has(id)) throw new InvalidPayload(`${activity.title}: unknown source credit "${id}"`);
    }
    const activityAssets = unique(activity.assetIds ?? [], `${activity.title} assets`);
    for (const id of activityAssets) {
      if (!assets.has(id)) throw new InvalidPayload(`${activity.title}: unknown asset "${id}"`);
      referenced.add(id);
    }
    for (const id of unique((activity.assetCaptions ?? []).map(({ assetId }) => assetId), `${activity.title} image captions`)) {
      if (!activityAssets.has(id)) throw new InvalidPayload(`${activity.title}: caption references an image outside the activity "${id}"`);
    }
  }
  for (const asset of manifest.assets ?? []) {
    if (!referenced.has(asset.id)) throw new InvalidPayload(`${asset.title}: asset is not referenced by an activity`);
    for (const id of unique(asset.sourceIds, `${asset.title} credits`)) {
      if (!credits.has(id)) throw new InvalidPayload(`${asset.title}: unknown source credit "${id}"`);
    }
  }
}

export function parsePackageManifest(value: unknown): CatalogManifest {
  const manifest = parse<CatalogManifest>(packageManifest, value, "manifest");
  if (manifest.kind === "capability") checkCapability(manifest);
  else if (manifest.kind === "lesson-pack") checkPack(manifest);
  else {
    unique((manifest.requiresPacks ?? []).map(({ id }) => id), "manifest.requiresPacks");
    if (Buffer.byteLength(JSON.stringify({ prompts: manifest.prompts })) > MAX_PROMPT_SHARE_BYTES) {
      throw new InvalidPayload("manifest.prompts: prompt collection downloads must be 250 KB or smaller");
    }
  }
  return manifest;
}

export function parsePackageSource(value: unknown): PackageSource {
  const request = parse<PackageSource>(source, value, "source");
  if (request.type === "file") checkPack(request.manifest);
  return request;
}

export function parseInstallPackage(value: unknown): InstallPackageCommand {
  const command = parse<InstallPackageCommand>(installCommand, value, "body");
  if (command.source.type === "file") checkPack(command.source.manifest);
  return command;
}

export function parsePackActivity(value: unknown): PackActivitySelection {
  return parse<PackActivitySelection>(obj({ id: materialId, version, activityId: materialId }), value, "body");
}

export function parseInstalledPack(value: unknown): InstalledPackSelection {
  return parse<InstalledPackSelection>(obj({ id: materialId, version }), value, "body");
}

export function parseUninstallCapability(value: unknown): UninstallCapabilityCommand {
  return parse<UninstallCapabilityCommand>(obj({
    kind: lit("capability.uninstall"), commandId: name(128), id: materialId, version, after: int({ min: 1 }),
  }), value, "body");
}

export function parsePackExport(value: unknown): PackExportSelection {
  const selection = parse<PackExportSelection>(obj({
    id: materialId, version, activityIds: arr(materialId, { min: 1, max: 64 }),
    omitAssetIds: optional(arr(materialId, { max: 64 })),
  }), value, "body");
  unique(selection.activityIds, "body.activityIds");
  unique(selection.omitAssetIds ?? [], "body.omitAssetIds");
  return selection;
}

export function parseLessonPackExport(value: unknown): LessonPackExportSelection {
  const selection = parse<LessonPackExportSelection>(obj({
    pageIds: arr(objectIdCheck, { min: 1, max: 64 }),
    title: summary.title,
    credit: obj(creditFields),
    // The pack limit applies to included files. Selected pages can reference more.
    omitAssetIds: optional(arr(materialId)),
  }), value, "body");
  unique(selection.pageIds, "body.pageIds");
  unique(selection.omitAssetIds ?? [], "body.omitAssetIds");
  return selection;
}
