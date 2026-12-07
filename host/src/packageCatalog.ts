import { type PackageManifest } from "@learnt/protocol";
import chessTool from "./catalog/chess-tool.json" with { type: "json" };
import gridPack from "./catalog/grid-pack.json" with { type: "json" };
import gridTool from "./catalog/grid-tool.json" with { type: "json" };
import { parsePackageManifest } from "./packageProtocol.ts";
import { canonicalJson } from "./store.ts";

export const bundledPackages = [gridPack, gridTool, chessTool].map(parsePackageManifest);

const MAX_CATALOG_BYTES = 4 * 1024 * 1024;
const CATALOG_TIMEOUT_MS = 2000;
const releaseKey = ({ kind, id, version }: PackageManifest) => `${kind}/${id}/${version}`;

async function readCatalog(url: URL): Promise<PackageManifest[]> {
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
  const feed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { schemaVersion?: unknown; packages?: unknown } | null;
  if (feed?.schemaVersion !== 1 || !Array.isArray(feed.packages)) throw new Error("Invalid catalog format");
  return feed.packages.map(parsePackageManifest);
}

export class CuratedCatalog {
  private readonly url: URL | undefined;
  private current: readonly PackageManifest[] = bundledPackages;
  private refreshing: Promise<void> | undefined;

  constructor(source?: string) {
    const url = source && URL.parse(source);
    if (url && !url.username && !url.password &&
        (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))) {
      this.url = url;
    }
  }

  packages(): readonly PackageManifest[] {
    return this.current;
  }

  async refresh(): Promise<void> {
    if (!this.url) return;
    this.refreshing ??= this.load(this.url).finally(() => { this.refreshing = undefined; });
    await this.refreshing;
  }

  private async load(url: URL): Promise<void> {
    try {
      const entries = await readCatalog(url);
      const next = new Map(bundledPackages.map((pkg) => [releaseKey(pkg), pkg]));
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
