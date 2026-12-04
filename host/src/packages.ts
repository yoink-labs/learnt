import {
  PACKAGE_SCHEMA_VERSION,
  type CapabilityManifest,
  type CapabilityRequirement,
  type DependencyPreview,
  type InstallPackageCommand,
  type InstalledPackage,
  type LessonPackManifest,
  type PackageEvents,
  type PackageInstalledEvent,
  type PackageLibrary,
  type PackageManifest,
  type PackagePreview,
  type PackageReceipt,
  type PackageSource,
  type PackageSummary,
  type PackActivitySelection,
  type PackExportSelection,
  type PackLessonMaterial,
} from "@learnt/protocol";
import chessTool from "./catalog/chess-tool.json" with { type: "json" };
import gridPack from "./catalog/grid-pack.json" with { type: "json" };
import gridTool from "./catalog/grid-tool.json" with { type: "json" };
import { type Database, utcnow } from "./db.ts";
import { parsePackageManifest } from "./packageProtocol.ts";
import { resolveRuntime } from "./packageRuntime.ts";
import { canonicalJson, CommandRejected, newId, payloadHash, type Store } from "./store.ts";

const curatedPackages = [gridPack, gridTool, chessTool].map(parsePackageManifest);

function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  return (a[0]! - b[0]!) || (a[1]! - b[1]!) || (a[2]! - b[2]!);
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
    private readonly curated: readonly PackageManifest[] = curatedPackages,
    private readonly resolve = resolveRuntime,
  ) {}

  catalog(): { packages: PackageSummary[] } {
    return { packages: this.curated.map(({ schemaVersion, kind, id, title, author, version, description }) =>
      ({ schemaVersion, kind, id, title, author, version, description })) };
  }

  downloadPack(id: string, version: string): LessonPackManifest {
    const pack = this.curated.find((p): p is LessonPackManifest => p.kind === "lesson-pack" && p.id === id && p.version === version);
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

  exportPack({ id, version, activityIds }: PackExportSelection): LessonPackManifest {
    const pack = this.installedPack(id, version);
    const selected = new Set(activityIds);
    const activities = pack.activities.filter((activity) => selected.has(activity.id));
    if (activities.length !== selected.size) throw new CommandRejected("not_found", "A selected activity is unavailable.", 404);

    const capabilities = new Set(activities.flatMap((activity) => activity.capabilities));
    const credits = new Set(activities.flatMap((activity) => activity.sourceIds));
    const share: LessonPackManifest = {
      schemaVersion: pack.schemaVersion,
      kind: "lesson-pack",
      id: pack.id,
      version: pack.version,
      title: pack.title,
      author: pack.author,
      description: pack.description,
      permissions: [],
      activities,
      requires: pack.requires.filter((requirement) => capabilities.has(requirement.id)),
      sources: pack.sources.filter((source) => credits.has(source.id)),
    };
    if (canonicalJson(share) !== canonicalJson(pack)) {
      const suffix = payloadHash("package.export", { ...share }).slice(0, 24);
      share.id = `share-${suffix}`;
    }
    return share;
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
        try {
          this.resolveCapability(requirement);
        } catch (error) {
          const reason = error instanceof Error ? error.message : "The host could not resolve this tool.";
          throw new CommandRejected("package_dependency_unavailable", `${activity.title}: ${reason}`, 409);
        }
      }

      const material: PackLessonMaterial = {
        packTitle: pack.title, packAuthor: pack.author, activity,
        sources: pack.sources.filter((source) => activity.sourceIds.includes(source.id)),
      };
      const { receipt, events } = store.createLessonIn(newId("cmd"), activity.title);
      const lessonId = receipt.lessonId;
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
        .map((row): PackageInstalledEvent => ({
          schemaVersion: PACKAGE_SCHEMA_VERSION,
          type: "package.installed",
          sequence: Number(row.sequence),
          commandId: String(row.command_id),
          result: {
            kind: row.kind as PackageManifest["kind"],
            id: String(row.package_id),
            version: String(row.version),
            installedAt: String(row.installed_at),
          },
        })),
    }));
  }

  /** The host can resolve an installed tool independently of any lesson or pack. */
  resolveCapability({ id, minimumVersion }: CapabilityRequirement): ReturnType<typeof resolveRuntime> {
    const row = this.db.get("SELECT manifest_json FROM installed_packages WHERE kind = 'capability' AND id = ?", id);
    const manifest = row && JSON.parse(String(row.manifest_json)) as CapabilityManifest;
    if (!manifest || !meetsVersion(manifest.version, minimumVersion)) {
      throw new CommandRejected("package_dependency_unavailable", `Install ${id} ${minimumVersion} or a compatible release first.`, 409);
    }
    return this.resolve(manifest);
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
      issue = this.runtimeIssue(installed);
      if (!issue) return { requirement, status: "installed", capability: installed };
    }
    const candidates = this.curated.filter((p): p is CapabilityManifest =>
      p.kind === "capability" && p.id === id && meetsVersion(p.version, minimumVersion))
      .sort((a, b) => compareVersions(b.version, a.version));
    for (const candidate of candidates) {
      const problem = updateIssue(candidate, installed) ?? this.runtimeIssue(candidate);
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

  private stage(source: PackageSource): { preview: PackagePreview; targets: PackageManifest[] } {
    const manifest = source.type === "file" ? source.manifest : this.curated.find((p) =>
      p.kind === source.kind && p.id === source.id && p.version === source.version);
    if (!manifest) throw new CommandRejected("not_found", "This package release is no longer in the catalog.", 404);

    const installed = this.installed().map((p) => p.manifest);
    const current = installed.find((p) => p.kind === manifest.kind && p.id === manifest.id);
    const capabilities = new Map(installed
      .filter((p): p is CapabilityManifest => p.kind === "capability").map((p) => [p.id, p]));
    const targets: PackageManifest[] = [];
    const dependencies: DependencyPreview[] = [];
    const issues: string[] = [];
    const versionIssue = updateIssue(manifest, current);
    if (versionIssue) issues.push(versionIssue);

    if (manifest.kind === "capability") {
      const issue = this.runtimeIssue(manifest);
      if (issue) issues.push(issue);
    } else {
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

  preview(source: PackageSource): PackagePreview {
    return this.db.read(() => this.stage(source).preview);
  }

  install(command: InstallPackageCommand): PackageReceipt {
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

      const { preview, targets } = this.stage(source);
      if (preview.token !== previewToken) {
        throw new CommandRejected("package_preview_changed", "The package or its dependencies changed. Review the updated preview and try again.", 409);
      }
      if (preview.issues.length) {
        throw new CommandRejected("package_install_failed", preview.issues.join(" "), 409);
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
}
