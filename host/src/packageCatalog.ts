import type { CatalogManifest, PackageManifest, PackagePreview, PackageSummary } from "@learnt/protocol";
import chessTool from "./catalog/chess-tool.json" with { type: "json" };
import gridPack from "./catalog/grid-pack.json" with { type: "json" };
import gridTool from "./catalog/grid-tool.json" with { type: "json" };
import { parsePackageManifest } from "./packageProtocol.ts";
import { releaseIssues } from "./packageRelease.ts";
import { canonicalJson, CommandRejected, payloadHash } from "./store.ts";

export const bundledPackages = [gridPack, gridTool, chessTool].map(parsePackageManifest)
  .filter((manifest) => manifest.kind !== "prompt-collection");

const MAX_CATALOG_BYTES = 4 * 1024 * 1024;
const CATALOG_TIMEOUT_MS = 2000;
const releaseKey = ({ kind, id, version }: CatalogManifest) => `${kind}/${id}/${version}`;

async function readCatalog(url: URL): Promise<CatalogManifest[]> {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
    headers: { accept: "application/json" },
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Catalog response unavailable");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_CATALOG_BYTES) {
      await reader.cancel();
      throw new Error("Catalog response too large");
    }
    chunks.push(value);
  }
  const feed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as {
    schemaVersion?: unknown; packages?: unknown; promptCollections?: unknown;
  } | null;
  if (feed?.schemaVersion !== 1 || !Array.isArray(feed.packages) ||
      (feed.promptCollections !== undefined && !Array.isArray(feed.promptCollections))) {
    throw new Error("Invalid catalog format");
  }
  const collections = (feed.promptCollections ?? []).map(parsePackageManifest);
  if (collections.some((collection) => collection.kind !== "prompt-collection")) {
    throw new Error("Expected a prompt collection");
  }
  return [...feed.packages.map(parsePackageManifest), ...collections];
}

export class CuratedCatalog {
  private readonly url: URL | undefined;
  private current: readonly CatalogManifest[] = bundledPackages;
  private refreshing: Promise<void> | undefined;

  constructor(source?: string) {
    const url = source && URL.parse(source);
    if (url && !url.username && !url.password &&
        (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))) {
      this.url = url;
    }
  }

  packages(): readonly PackageManifest[] {
    return this.current.filter((manifest) => manifest.kind !== "prompt-collection");
  }

  summaries(): { packages: PackageSummary[] } {
    return { packages: this.current.map(({ schemaVersion, kind, id, title, author, version, description }) =>
      ({ schemaVersion, kind, id, title, author, version, description })) };
  }

  async previewCollection(id: string, version: string): Promise<PackagePreview> {
    await this.refresh();
    const manifest = this.current.find((entry) => entry.kind === "prompt-collection" && entry.id === id && entry.version === version);
    if (!manifest) throw new CommandRejected("not_found", "This prompt collection release is no longer in the catalog.", 404);
    const issues = releaseIssues(manifest);
    const token = payloadHash("package.preview", { manifest, issues });
    return { manifest, installedVersion: null, dependencies: [], issues, token };
  }

  async refresh(): Promise<void> {
    if (!this.url) return;
    this.refreshing ??= this.load(this.url).finally(() => { this.refreshing = undefined; });
    await this.refreshing;
  }

  private async load(url: URL): Promise<void> {
    try {
      const entries = await readCatalog(url);
      const next = new Map<string, CatalogManifest>(bundledPackages.map((pkg) => [releaseKey(pkg), pkg]));
      const seen = new Set<string>();
      for (const entry of entries) {
        const key = releaseKey(entry);
        const bundled = next.get(key);
        if (seen.has(key) || (bundled && canonicalJson(bundled) !== canonicalJson(entry))) {
          throw new Error("Conflicting catalog release");
        }
        seen.add(key);
        next.set(key, entry);
      }
      this.current = [...next.values()];
    } catch {
      // Keep the last validated snapshot available through network and publisher failures.
    }
  }
}
