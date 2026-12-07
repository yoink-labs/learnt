import { createHash } from "node:crypto";
import type { CatalogManifest } from "@learnt/protocol";
import hostPackage from "../package.json" with { type: "json" };
import { canonicalJson } from "./store.ts";

export function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  return (a[0]! - b[0]!) || (a[1]! - b[1]!) || (a[2]! - b[2]!);
}

export function releaseContentHash({ contentHash: _declared, ...content }: CatalogManifest): string {
  return createHash("sha256").update(canonicalJson(content)).digest("hex");
}

export function releaseIssues(manifest: CatalogManifest): string[] {
  const issues: string[] = [];
  const hostVersion = hostPackage.version;
  const range = manifest.compatibleHost;
  if (range && (compareVersions(hostVersion, range.minimum) < 0 || compareVersions(hostVersion, range.before) >= 0)) {
    issues.push(`${manifest.title} requires host ${range.minimum} or later, below ${range.before}. This host is ${hostVersion}.`);
  }
  if (manifest.contentHash !== undefined && manifest.contentHash !== releaseContentHash(manifest)) {
    issues.push(`${manifest.title} ${manifest.version} failed content verification. Its content does not match the declared SHA-256 hash.`);
  }
  return issues;
}
