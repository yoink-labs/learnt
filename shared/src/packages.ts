import type { ImageAsset } from "./assets.ts";

/** Catalog packages share material and host tools. Learner history has its own library records. */
export const PACKAGE_SCHEMA_VERSION = 1 as const;
export const MAX_PACK_FILE_BYTES = 512 * 1024;

export type PackagePermission = "read_activity" | "run_engine";

export interface PackageSummary {
  schemaVersion: typeof PACKAGE_SCHEMA_VERSION;
  kind: "capability" | "lesson-pack" | "prompt-collection";
  id: string;
  /** Stable major.minor.patch release. */
  version: string;
  title: string;
  author: string;
  description: string;
}

export interface EngineDependency {
  kind: "npm" | "npm-wasm";
  package: string;
  /** Exact version of the package provisioned alongside the host. */
  version: string;
  /** Package-relative JS or WASM entry. */
  entry: string;
}

interface ReleaseManifest extends PackageSummary {
  /** Stable host versions in the interval [minimum, before). */
  compatibleHost?: { minimum: string; before: string };
  /** Lowercase SHA-256 hex digest of the canonical manifest with this field omitted. */
  contentHash?: string;
}

export interface CapabilityManifest extends ReleaseManifest {
  kind: "capability";
  permissions: PackagePermission[];
  /** An implementation registered by the host. */
  tool: string;
  engine?: EngineDependency;
}

export interface CapabilityRequirement {
  id: string;
  /** Accepts this or a later stable release in the same major version. */
  minimumVersion: string;
}

export interface PackActivity {
  id: string;
  title: string;
  prompt: string;
  explanation: string;
  position?: { format: string; value: string };
  diagram?: { description: string; rows: string[] };
  /** Every capability an activity uses must appear in the pack requirements. */
  capabilities: string[];
  sourceIds: string[];
  assetIds?: string[];
  /** Captions scoped to this activity's references. Older packs may caption the file itself. */
  assetCaptions?: { assetId: string; caption: string }[];
}

export interface PackAssetReference {
  id: string;
  title: string;
  caption?: string;
  sourceIds: string[];
  hash: string;
  mime: ImageAsset["mime"];
}

export interface PackAsset extends PackAssetReference {
  /** Inline, canonical base64. An incomplete input may declare a file without providing its bytes. */
  data?: string;
}

export function packActivityCaption(activity: PackActivity, asset: PackAssetReference): string | undefined {
  return activity.assetCaptions?.find(({ assetId }) => assetId === asset.id)?.caption ?? asset.caption;
}

export interface PackSourceCredit {
  id: string;
  title: string;
  author: string;
  url?: string;
  license?: string;
}

export interface LessonPackManifest extends ReleaseManifest {
  kind: "lesson-pack";
  permissions: [];
  requires: CapabilityRequirement[];
  activities: PackActivity[];
  sources: PackSourceCredit[];
  assets?: PackAsset[];
}

export type PackageManifest = CapabilityManifest | LessonPackManifest;

export interface PromptCollectionManifest extends ReleaseManifest {
  kind: "prompt-collection";
  permissions: [];
  prompts: { title: string; text: string }[];
  suggestedActivities?: string[];
  requiresPacks?: { id: string; title: string; minimumVersion: string }[];
}

export type CatalogManifest = PackageManifest | PromptCollectionManifest;

export type PackageSource =
  | { type: "catalog"; kind: CatalogManifest["kind"]; id: string; version: string }
  | { type: "file"; manifest: LessonPackManifest };

export interface DependencyPreview {
  requirement: CapabilityRequirement;
  status: "installed" | "available" | "unavailable";
  capability: CapabilityManifest | null;
  activities: string[];
  issue?: string;
}

export interface InstalledPackage {
  manifest: PackageManifest;
  installedAt: string;
}

export interface PackagePreview {
  manifest: CatalogManifest;
  installedVersion: string | null;
  dependencies: DependencyPreview[];
  issues: string[];
  /** Binds an install command to the staged content and executable tools shown in preview. */
  token: string;
}

export interface InstallPackageCommand {
  kind: "package.install";
  commandId: string;
  source: PackageSource;
  previewToken: string;
}

export interface PackageReceipt {
  commandId: string;
  sequence: number;
  result: { installed: InstalledPackage[] };
}

export interface UninstallCapabilityCommand {
  kind: "capability.uninstall";
  commandId: string;
  id: string;
  version: string;
  /** Sequence of the installed package list in which this tool was selected. */
  after: number;
}

export interface PackageUninstalledEvent {
  schemaVersion: typeof PACKAGE_SCHEMA_VERSION;
  type: "package.uninstalled";
  sequence: number;
  commandId: string;
  result: { kind: "capability"; id: string; version: string; uninstalledAt: string };
}

export interface PackageInstalledEvent {
  schemaVersion: typeof PACKAGE_SCHEMA_VERSION;
  type: "package.installed";
  sequence: number;
  commandId: string;
  result: { kind: PackageManifest["kind"]; id: string; version: string; installedAt: string };
}

export interface PackageLibrary {
  latestSequence: number;
  packages: InstalledPackage[];
}

export interface PackageEvents {
  latestSequence: number;
  events: (PackageInstalledEvent | PackageUninstalledEvent)[];
}

export interface InstalledPackSelection {
  id: string;
  version: string;
}

export interface PackDependencyIssue {
  capabilityId: string;
  activityIds: string[];
  reason: string;
}

export interface PackActivitySelection extends InstalledPackSelection {
  activityId: string;
}

export interface PackExportSelection {
  id: string;
  version: string;
  activityIds: string[];
  omitAssetIds?: string[];
}

export interface LessonPackExportSelection {
  pageIds: string[];
  title: string;
  credit: Omit<PackSourceCredit, "id">;
  omitAssetIds?: string[];
}

export interface PackExportPreview {
  manifest: LessonPackManifest;
  assets: (PackAssetReference & {
    status: "included" | "omitted" | "missing" | "damaged" | "pack_limit";
    activityTitles: string[];
  })[];
}

export interface PackLessonMaterial {
  packTitle: string;
  packAuthor: string;
  activity: PackActivity;
  sources: PackSourceCredit[];
  assets?: PackAssetReference[];
}
