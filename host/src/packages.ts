import {
  MAX_PACK_FILE_BYTES,
  PACKAGE_SCHEMA_VERSION,
  packActivityCaption,
  type CapabilityManifest,
  type CapabilityRequirement,
  type DependencyPreview,
  type InstallPackageCommand,
  type InstalledPackSelection,
  type InstalledPackage,
  type LessonPackManifest,
  type LessonPackExportSelection,
  type PackageEvents,
  type PackageInstalledEvent,
  type PackageLibrary,
  type PackageManifest,
  type PackagePreview,
  type PackageReceipt,
  type PackageSource,
  type PackActivitySelection,
  type PackDependencyIssue,
  type PackAssetReference,
  type PackAsset,
  type PackExportPreview,
  type PackExportSelection,
  type PackLessonMaterial,
  type PackageUninstalledEvent,
  type UninstallCapabilityCommand,
} from "@learnt/protocol";
import { hashImage, type AssetStore, type PreparedImage } from "./assets.ts";
import { type Database, utcnow } from "./db.ts";
import { registerAsset } from "./lessonAssets.ts";
import { notebookPages } from "./notebook.ts";
import { parsePackageManifest } from "./packageProtocol.ts";
import { bundledPackages } from "./packageCatalog.ts";
import { compareVersions, releaseContentHash, releaseIssues } from "./packageRelease.ts";
import { resolveRuntime } from "./packageRuntime.ts";
import { canonicalJson, CommandRejected, newId, payloadHash, type Store } from "./store.ts";

type CheckedAssets = Map<string, PreparedImage | string>;

function assetKey(asset: PackAsset): string {
  return canonicalJson(asset);
}

function meetsVersion(version: string, minimum: string): boolean {
  return version.split(".")[0] === minimum.split(".")[0] && compareVersions(version, minimum) >= 0;
}

function updateIssue(manifest: PackageManifest, current: PackageManifest | undefined): string | undefined {
  if (!current) return;
  const cmp = compareVersions(manifest.version, current.version);
  if (cmp < 0) return `${manifest.title} ${current.version} is already installed. Install a newer release to replace it.`;
  if (cmp === 0 && canonicalJson(manifest) !== canonicalJson(current)) {
    return `${manifest.title} ${manifest.version} has different contents from the installed release. Use a new version.`;
  }
}

export class PackageStore {
  constructor(
    private readonly db: Database,
    private readonly curated: () => readonly PackageManifest[] = () => bundledPackages,
    private readonly resolve = resolveRuntime,
    private readonly assets?: AssetStore,
  ) {}

  downloadPack(id: string, version: string): LessonPackManifest {
    const pack = this.curated().find((p): p is LessonPackManifest => p.kind === "lesson-pack" && p.id === id && p.version === version);
    if (!pack) throw new CommandRejected("not_found", "This lesson pack release is no longer in the catalog.", 404);
    return pack;
  }

  private installedPack(id: string, version: string): LessonPackManifest {
    const row = this.db.get("SELECT manifest_json FROM installed_packages WHERE kind = 'lesson-pack' AND id = ?", id);
    const pack = row && JSON.parse(String(row.manifest_json)) as LessonPackManifest;
    if (!pack || pack.version !== version) {
      throw new CommandRejected("not_found", "This pack release is no longer installed. Refresh the installed packages.", 404);
    }
    return pack;
  }

  installedDependencyIssues({ id, version }: InstalledPackSelection): PackDependencyIssue[] {
    return this.db.read(() => {
      const pack = this.installedPack(id, version);
      const issues: PackDependencyIssue[] = [];
      for (const requirement of pack.requires) {
        const activityIds = pack.activities.filter((activity) => activity.capabilities.includes(requirement.id))
          .map((activity) => activity.id);
        if (!activityIds.length) continue;
        const reason = this.installedCapabilityIssue(requirement);
        if (reason !== undefined) issues.push({ capabilityId: requirement.id, activityIds, reason });
      }
      return issues;
    });
  }

  private installedCapabilityIssue(requirement: CapabilityRequirement): string | undefined {
    try {
      this.resolveCapability(requirement);
    } catch (error) {
      if (error instanceof CommandRejected && error.code === "package_dependency_unavailable") return error.message;
      throw error;
    }
  }

  exportPack(request: PackExportSelection): LessonPackManifest {
    const selection = this.previewExport(request);
    if (selection.assets.some(({ status, id }) => status !== "included" && !request.omitAssetIds?.includes(id))) {
      throw new CommandRejected("package_asset_unavailable", "Review missing or damaged files before exporting.", 409);
    }
    return selection.manifest;
  }

  private exportBytes(asset: PackAsset): Buffer | null {
    if (!this.assets || !this.db.get("SELECT 1 FROM assets WHERE hash = ?", asset.hash)) return null;
    const image = this.assets.get(asset.hash);
    if (asset.mime !== image.mime) throw new Error("Asset type has changed.");
    return this.assets.verifiedBytes(image);
  }

  previewExport({ id, version, activityIds, omitAssetIds = [] }: PackExportSelection): PackExportPreview {
    const pack = this.installedPack(id, version);
    const selected = new Set(activityIds);
    const activities = pack.activities.filter((activity) => selected.has(activity.id));
    if (activities.length !== selected.size) throw new CommandRejected("not_found", "A selected activity is unavailable.", 404);

    const preview = this.prepareExport(pack, activities, omitAssetIds);
    const share = preview.manifest;
    if (canonicalJson({ ...share, contentHash: pack.contentHash }) !== canonicalJson(pack)) {
      const suffix = payloadHash("package.export", { ...share }).slice(0, 24);
      share.id = `share-${suffix}`;
    }
    if (pack.contentHash !== undefined) share.contentHash = releaseContentHash(share);
    return preview;
  }

  previewLessonExport(lessonId: string, { pageIds, title, credit, omitAssetIds = [] }: LessonPackExportSelection): PackExportPreview {
    return this.db.read(() => {
      if (!this.db.get("SELECT 1 FROM lessons WHERE id = ?", lessonId)) {
        throw new CommandRejected("not_found", "Lesson not found.", 404);
      }
      const selected = new Set(pageIds);
      const pages = notebookPages(this.db, lessonId).filter((page) => selected.has(page.id));
      if (pages.length !== selected.size) throw new CommandRejected("not_found", "A selected Notebook page is unavailable.", 404);

      // The export reads only selected current pages and their live image placements.
      const objectIds = pages.flatMap((page) => page.blocks.flatMap((block) => block.kind === "diagram" ? block.objectIds : []));
      const images = new Map<string, PackAssetReference>();
      const rows = this.db.all(`
        SELECT o.id, a.hash, a.mime, json_extract(o.state_json, '$.text') AS label, la.caption
          FROM canvas_objects o JOIN assets a ON a.hash = json_extract(o.state_json, '$.assetHash')
          JOIN object_revisions origin ON origin.object_id = o.id AND origin.revision = 1
          LEFT JOIN lesson_assets la ON la.lesson_id = o.lesson_id AND la.asset_hash = a.hash
            AND la.page = COALESCE(json_extract(origin.payload_json, '$.importSource.page'), 0)
            AND la.removed_at IS NULL
          WHERE o.lesson_id = ? AND o.deleted = 0 AND o.kind = 'image'
            AND o.id IN (SELECT value FROM json_each(?))`, lessonId, JSON.stringify(objectIds));
      const source = { ...credit, id: "teaching-material" };
      for (const row of rows) {
        const hash = String(row.hash);
        images.set(String(row.id), {
          id: `image-${hash}`, title: String(row.label ?? "").trim().slice(0, 200) || "Notebook image",
          ...(row.caption && { caption: String(row.caption) }),
          hash, mime: row.mime as PackAssetReference["mime"], sourceIds: [source.id],
        });
      }

      const files = new Map<string, PackAssetReference>();
      const activities = pages.map((page, index) => {
        const passages: string[] = [];
        const references = new Map<string, PackAssetReference>();
        for (const block of page.blocks) {
          if (block.kind === "passage") passages.push(block.text);
          else for (const objectId of block.objectIds) {
            const image = images.get(objectId);
            if (!image || references.has(image.id)) continue;
            references.set(image.id, image);
            if (!files.has(image.id)) {
              const { caption: _, ...file } = image;
              files.set(file.id, file);
            }
          }
        }
        const explanation = passages.join("\n\n");
        if (!explanation.trim()) {
          throw new CommandRejected("invalid_export_material", `Add a saved passage to “${page.title}” before sharing it.`, 400);
        }
        if (page.title.length > 120 || explanation.length > 8000) {
          throw new CommandRejected("invalid_export_material", `“${page.title}” exceeds the pack limit of 120 characters for a page title or 8,000 for its passages.`, 400);
        }
        const assetCaptions = [...references.values()].flatMap(({ id, caption }) => caption ? [{ assetId: id, caption }] : []);
        return {
          id: `page-${index + 1}`, title: page.title,
          prompt: `Review ${page.title}.`, explanation,
          capabilities: [], sourceIds: [source.id], ...(references.size && { assetIds: [...references.keys()] }),
          ...(assetCaptions.length && { assetCaptions }),
        };
      });
      const pack: LessonPackManifest = {
        schemaVersion: PACKAGE_SCHEMA_VERSION, kind: "lesson-pack",
        id: "share-000000000000000000000000", version: "1.0.0", title, author: source.author,
        description: "Teaching material from a lesson notebook.",
        permissions: [], requires: [], activities, sources: [source],
        ...(files.size && { assets: [...files.values()] }),
      };
      const preview = this.prepareExport(pack, activities, omitAssetIds, true);
      preview.manifest.id = `share-${payloadHash("package.export", { ...preview.manifest }).slice(0, 24)}`;
      parsePackageManifest(preview.manifest);
      return preview;
    });
  }

  private prepareExport(
    pack: LessonPackManifest, activities: LessonPackManifest["activities"], omitAssetIds: string[], limitImages = false,
  ): PackExportPreview {
    const referenced = new Set(activities.flatMap((activity) => activity.assetIds ?? []));
    const omitted = new Set(omitAssetIds);
    if (omitAssetIds.some((assetId) => !referenced.has(assetId))) {
      throw new CommandRejected("not_found", "An omitted file is not referenced by the selected activities.", 404);
    }
    const capabilities = new Set(activities.flatMap((activity) => activity.capabilities));
    const manifestFor = (assets: PackAsset[]): LessonPackManifest => {
      const included = new Set(assets.map((asset) => asset.id));
      const credits = new Set([...activities, ...assets].flatMap((material) => material.sourceIds));
      return {
        schemaVersion: pack.schemaVersion,
        kind: "lesson-pack",
        id: pack.id,
        version: pack.version,
        title: pack.title,
        author: pack.author,
        description: pack.description,
        ...(pack.compatibleHost && { compatibleHost: pack.compatibleHost }),
        permissions: [],
        activities: activities.map(({ assetIds, assetCaptions, ...activity }) => {
          const references = assetIds?.filter((assetId) => included.has(assetId));
          const captions = assetCaptions?.filter(({ assetId }) => included.has(assetId));
          return {
            ...activity,
            ...(references?.length && { assetIds: references }),
            ...(captions?.length && { assetCaptions: captions }),
          };
        }),
        requires: pack.requires.filter((requirement) => capabilities.has(requirement.id)),
        sources: pack.sources.filter((source) => credits.has(source.id)),
        ...(assets.length && { assets }),
      };
    };
    const assets: PackAsset[] = [];
    const items: PackExportPreview["assets"] = [];
    for (const { data: _data, ...asset } of pack.assets ?? []) {
      if (!referenced.has(asset.id)) continue;
      const activityTitles = activities.filter((activity) => activity.assetIds?.includes(asset.id)).map(({ title }) => title);
      let status: PackExportPreview["assets"][number]["status"];
      try {
        const bytes = this.exportBytes(asset);
        if (!bytes) status = "missing";
        else if (omitted.has(asset.id)) status = "omitted";
        else if (limitImages && bytes.length > MAX_PACK_FILE_BYTES * 3 / 4) status = "pack_limit";
        else {
          const file = { ...asset, data: bytes.toString("base64") };
          const candidate = limitImages ? manifestFor([...assets, file]) : null;
          if (candidate && (assets.length >= 64 || candidate.activities.some((item) => (item.assetIds?.length ?? 0) > 32)
            || Buffer.byteLength(JSON.stringify(candidate)) > MAX_PACK_FILE_BYTES)) status = "pack_limit";
          else {
            status = "included";
            assets.push(file);
          }
        }
      } catch {
        status = "damaged";
      }
      const { caption: _, ...reference } = asset;
      items.push({ ...reference, activityTitles, status });
    }
    return { manifest: manifestFor(assets), assets: items };
  }

  openActivity(store: Store, { id, version, activityId }: PackActivitySelection) {
    return this.db.write(() => {
      const prior = this.db.get(
        "SELECT lesson_id FROM pack_lessons WHERE package_id = ? AND version = ? AND activity_id = ?", id, version, activityId,
      );
      if (prior) return { lessonId: String(prior.lesson_id), events: [] };

      const pack = this.installedPack(id, version);
      const activity = pack.activities.find((item) => item.id === activityId);
      if (!activity) throw new CommandRejected("not_found", "This activity is unavailable.", 404);
      for (const requirement of pack.requires) {
        if (!activity.capabilities.includes(requirement.id)) continue;
        const reason = this.installedCapabilityIssue(requirement);
        if (reason !== undefined) {
          throw new CommandRejected("package_dependency_unavailable", `${activity.title}: ${reason}`, 409);
        }
      }

      const files = (pack.assets ?? []).filter((asset) => activity.assetIds?.includes(asset.id))
        .map(({ data: _, ...asset }) => {
          const caption = packActivityCaption(activity, asset);
          return { ...asset, ...(caption && { caption }) };
        });
      const credits = new Set([activity, ...files].flatMap((item) => item.sourceIds));
      const material: PackLessonMaterial = {
        packTitle: pack.title, packAuthor: pack.author, activity,
        sources: pack.sources.filter((source) => credits.has(source.id)),
        ...(files.length && { assets: files }),
      };
      const { receipt, events } = store.createLessonIn(newId("cmd"), activity.title);
      const lessonId = receipt.lessonId;
      for (const asset of files) {
        if (this.db.get("SELECT 1 FROM assets WHERE hash = ?", asset.hash)) {
          registerAsset(this.db, lessonId, {
            hash: asset.hash, name: asset.title, source: "unknown", caption: asset.caption,
          });
        }
      }
      this.db.run("INSERT INTO pack_lessons VALUES (?, ?, ?, ?, ?)", id, version, activityId, lessonId, JSON.stringify(material));
      return { lessonId, events };
    });
  }

  private installed(): InstalledPackage[] {
    return this.db.all("SELECT manifest_json, installed_at FROM installed_packages ORDER BY kind, id")
      .map((row) => ({ manifest: JSON.parse(String(row.manifest_json)) as PackageManifest, installedAt: String(row.installed_at) }));
  }

  private sequence(): number {
    return Number(this.db.get("SELECT COALESCE(MAX(sequence), 0) AS sequence FROM package_events")!.sequence);
  }

  library(): PackageLibrary {
    return this.db.read(() => ({ latestSequence: this.sequence(), packages: this.installed() }));
  }

  events(after: number): PackageEvents {
    return this.db.read(() => ({
      latestSequence: this.sequence(),
      events: this.db.all("SELECT * FROM package_events WHERE sequence > ? ORDER BY sequence LIMIT 100", after)
        .map((row): PackageInstalledEvent | PackageUninstalledEvent => {
          const event = {
            schemaVersion: PACKAGE_SCHEMA_VERSION,
            sequence: Number(row.sequence),
            commandId: String(row.command_id),
          };
          const release = { id: String(row.package_id), version: String(row.version) };
          return row.uninstalled_at ? {
            ...event, type: "package.uninstalled",
            result: { ...release, kind: "capability", uninstalledAt: String(row.uninstalled_at) },
          } : {
            ...event, type: "package.installed",
            result: { ...release, kind: row.kind as PackageManifest["kind"], installedAt: String(row.installed_at) },
          };
        }),
    }));
  }

  /** The host can resolve an installed tool independently of any lesson or pack. */
  resolveCapability({ id, minimumVersion }: CapabilityRequirement): ReturnType<typeof resolveRuntime> {
    const row = this.db.get("SELECT manifest_json FROM installed_packages WHERE kind = 'capability' AND id = ?", id);
    const manifest = row && JSON.parse(String(row.manifest_json)) as CapabilityManifest;
    if (!manifest || !meetsVersion(manifest.version, minimumVersion)) {
      throw new CommandRejected("package_dependency_unavailable", `Install ${id} ${minimumVersion} or a compatible release first.`, 409);
    }
    try {
      const issue = releaseIssues(manifest)[0];
      if (issue) throw new Error(issue);
      return this.resolve(manifest);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The host could not resolve this tool.";
      throw new CommandRejected("package_dependency_unavailable", message, 409);
    }
  }

  capabilityAvailable(requirement: CapabilityRequirement): boolean {
    try {
      this.resolveCapability(requirement);
      return true;
    } catch (error) {
      if (error instanceof CommandRejected && error.code === "package_dependency_unavailable") return false;
      throw error;
    }
  }

  private runtimeIssue(manifest: CapabilityManifest): string | undefined {
    try {
      this.resolve(manifest);
    } catch (error) {
      return error instanceof Error ? error.message : "The host could not resolve this tool.";
    }
  }

  private dependency(requirement: CapabilityRequirement, installed?: CapabilityManifest): Omit<DependencyPreview, "activities"> {
    const { id, minimumVersion } = requirement;
    let issue: string | undefined;
    if (installed && meetsVersion(installed.version, minimumVersion)) {
      issue = releaseIssues(installed)[0] ?? this.runtimeIssue(installed);
      if (!issue) return { requirement, status: "installed", capability: installed };
    }
    const candidates = this.curated().filter((p): p is CapabilityManifest =>
      p.kind === "capability" && p.id === id && meetsVersion(p.version, minimumVersion))
      .sort((a, b) => compareVersions(b.version, a.version));
    for (const candidate of candidates) {
      const problem = updateIssue(candidate, installed) ?? releaseIssues(candidate)[0] ?? this.runtimeIssue(candidate);
      if (!problem) return { requirement, status: "available", capability: candidate };
      issue ??= problem;
    }
    return {
      requirement,
      status: "unavailable",
      capability: candidates[0] ?? installed ?? null,
      issue: issue ?? `No compatible release of ${id} is available. Requires ${minimumVersion} or later in the same major version.`,
    };
  }

  private manifest(source: PackageSource): PackageManifest | undefined {
    return source.type === "file" ? source.manifest : this.curated().find((p) =>
      p.kind === source.kind && p.id === source.id && p.version === source.version);
  }

  async inspectAssets(source: PackageSource): Promise<CheckedAssets> {
    const checked: CheckedAssets = new Map();
    const manifest = this.manifest(source);
    if (manifest?.kind !== "lesson-pack") return checked;
    for (const asset of manifest.assets ?? []) {
      const key = assetKey(asset);
      const label = `${asset.title} (${asset.id})`;
      if (!asset.data) {
        checked.set(key, `${label}: missing file.`);
        continue;
      }
      const bytes = Buffer.from(asset.data, "base64");
      if (bytes.toString("base64") !== asset.data || hashImage(bytes) !== asset.hash) {
        checked.set(key, `${label}: file checksum or encoding is invalid.`);
        continue;
      }
      try {
        const image = await this.assets?.prepare(bytes);
        if (!image || image.hash !== asset.hash || image.mime !== asset.mime) throw new Error("Invalid pack image");
        checked.set(key, image);
      } catch {
        checked.set(key, `${label}: expected a supported image with its original metadata removed.`);
      }
    }
    return checked;
  }

  private stage(source: PackageSource, checked: CheckedAssets): { preview: PackagePreview; targets: PackageManifest[] } {
    const manifest = this.manifest(source);
    if (!manifest) throw new CommandRejected("not_found", "This package release is no longer in the catalog.", 404);

    const installed = this.installed().map((p) => p.manifest);
    const current = installed.find((p) => p.kind === manifest.kind && p.id === manifest.id);
    const capabilities = new Map(installed
      .filter((p): p is CapabilityManifest => p.kind === "capability").map((p) => [p.id, p]));
    const targets: PackageManifest[] = [];
    const dependencies: DependencyPreview[] = [];
    const issues = releaseIssues(manifest);
    const versionIssue = updateIssue(manifest, current);
    if (versionIssue) issues.push(versionIssue);

    if (manifest.kind === "capability" && !issues.length) {
      const issue = this.runtimeIssue(manifest);
      if (issue) issues.push(issue);
    } else if (manifest.kind === "lesson-pack") {
      for (const asset of manifest.assets ?? []) {
        const image = checked.get(assetKey(asset));
        if (!image || typeof image === "string") issues.push(image ?? `${asset.title}: file could not be verified. Preview again.`);
      }
      for (const requirement of manifest.requires) {
        const dependency = this.dependency(requirement, capabilities.get(requirement.id));
        const activities = manifest.activities.filter((a) => a.capabilities.includes(requirement.id)).map((a) => a.title);
        dependencies.push({ ...dependency, activities });
        if (dependency.status === "available" && dependency.capability) targets.push(dependency.capability);
        if (dependency.issue) {
          issues.push(activities.length ? `${activities.join(", ")}: ${dependency.issue}` : dependency.issue);
        }
      }
    }
    targets.push(manifest);

    // A replacement must also keep the other installed packs usable.
    for (const candidate of targets) {
      if (candidate.kind !== "capability") continue;
      for (const pack of installed) {
        if (pack.kind !== "lesson-pack" || (manifest.kind === "lesson-pack" && pack.id === manifest.id)) continue;
        const requirement = pack.requires.find((r) => r.id === candidate.id);
        if (requirement && !meetsVersion(candidate.version, requirement.minimumVersion)) {
          issues.push(`${pack.title} requires ${candidate.title} ${requirement.minimumVersion}. This release is incompatible.`);
        }
      }
    }

    const token = payloadHash("package.preview", { manifest, dependencies, installedVersion: current?.version ?? null, issues });
    return {
      preview: { manifest, installedVersion: current?.version ?? null, dependencies, issues, token },
      targets,
    };
  }

  preview(source: PackageSource, checked: CheckedAssets = new Map()): PackagePreview {
    return this.db.read(() => this.stage(source, checked).preview);
  }

  install(command: InstallPackageCommand, checked: CheckedAssets = new Map()): PackageReceipt {
    const { commandId, source, previewToken } = command;
    const hash = payloadHash(command.kind, { source, previewToken });
    return this.db.write(() => {
      const existing = this.db.get("SELECT payload_hash, receipt_json FROM package_receipts WHERE command_id = ?", commandId);
      if (existing) {
        if (existing.payload_hash !== hash) {
          throw new CommandRejected("command_id_reused", "This command ID was already used with different content.", 409);
        }
        return JSON.parse(String(existing.receipt_json)) as PackageReceipt;
      }

      const { preview, targets } = this.stage(source, checked);
      if (preview.token !== previewToken) {
        throw new CommandRejected("package_preview_changed", "The package or its dependencies changed. Review the updated preview and try again.", 409);
      }
      if (preview.issues.length) {
        throw new CommandRejected("package_install_failed", preview.issues.join(" "), 409);
      }

      if (preview.manifest.kind === "lesson-pack") {
        for (const asset of preview.manifest.assets ?? []) {
          const image = checked.get(assetKey(asset));
          if (image && typeof image !== "string") this.assets!.persist(image, true);
        }
      }

      // The staged content, checks, active versions, events and receipt commit together.
      const now = utcnow();
      const installed = targets.map((manifest): InstalledPackage => {
        const previous = this.db.get("SELECT manifest_json, installed_at FROM installed_packages WHERE kind = ? AND id = ?", manifest.kind, manifest.id);
        const json = canonicalJson(manifest);
        if (previous?.manifest_json === json) return { manifest, installedAt: String(previous.installed_at) };

        this.db.run(
          `INSERT INTO installed_packages (kind, id, manifest_json, installed_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(kind, id) DO UPDATE SET manifest_json = excluded.manifest_json, installed_at = excluded.installed_at`,
          manifest.kind, manifest.id, json, now,
        );
        this.db.run(
          "INSERT INTO package_events (command_id, kind, package_id, version, installed_at) VALUES (?, ?, ?, ?, ?)",
          commandId, manifest.kind, manifest.id, manifest.version, now,
        );
        return { manifest, installedAt: now };
      });
      const receipt: PackageReceipt = { commandId, sequence: this.sequence(), result: { installed } };
      this.db.run("INSERT INTO package_receipts VALUES (?, ?, ?)", commandId, hash, JSON.stringify(receipt));
      return receipt;
    });
  }

  uninstall(command: UninstallCapabilityCommand): PackageUninstalledEvent {
    const { commandId, id, version, after } = command;
    const hash = payloadHash(command.kind, { id, version, after });
    return this.db.write(() => {
      const existing = this.db.get("SELECT payload_hash, receipt_json FROM package_receipts WHERE command_id = ?", commandId);
      if (existing) {
        if (existing.payload_hash !== hash) {
          throw new CommandRejected("command_id_reused", "This command ID was already used with different content.", 409);
        }
        return JSON.parse(String(existing.receipt_json)) as PackageUninstalledEvent;
      }

      const row = this.db.get("SELECT manifest_json, installed_at FROM installed_packages WHERE kind = 'capability' AND id = ?", id);
      const changed = this.db.get("SELECT 1 FROM package_events WHERE sequence > ? AND kind = 'capability' AND package_id = ? LIMIT 1", after, id);
      if (!row || (JSON.parse(String(row.manifest_json)) as CapabilityManifest).version !== version || changed || after > this.sequence()) {
        throw new CommandRejected("package_installation_changed", "This installation changed. Refresh installed packages before trying again.", 409);
      }

      // Lesson material, attempts and shared assets live outside the installation record.
      this.db.run("DELETE FROM installed_packages WHERE kind = 'capability' AND id = ?", id);
      const uninstalledAt = utcnow();
      this.db.run(
        "INSERT INTO package_events (command_id, kind, package_id, version, installed_at, uninstalled_at) VALUES (?, 'capability', ?, ?, ?, ?)",
        commandId, id, version, String(row.installed_at), uninstalledAt,
      );
      const receipt: PackageUninstalledEvent = {
        schemaVersion: PACKAGE_SCHEMA_VERSION, type: "package.uninstalled", commandId, sequence: this.sequence(),
        result: { kind: "capability", id, version, uninstalledAt },
      };
      this.db.run("INSERT INTO package_receipts VALUES (?, ?, ?)", commandId, hash, JSON.stringify(receipt));
      return receipt;
    });
  }
}
