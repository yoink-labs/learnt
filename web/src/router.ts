import { useEffect, useState } from "react";
import { MAX_ATTACHMENT_PAGES, SEARCH_FILTERS, type SearchFilter, type SearchLocation } from "@learnt/protocol";

import { SECTIONS, type Section } from "./settings/sections.ts";

/** Where to land in a lesson. A canvas target found by search names the revision it was found at (S14). */
export type LessonTarget =
  | { kind: "canvas"; id: string; revision?: number; citation?: true }
  | { kind: "question"; id: string; version: number }
  | { kind: "message"; id: string; range?: { start: number; end: number }; canvasSequence?: number; attachment?: Extract<SearchLocation, { kind: "message" }>["attachment"] }
  | { kind: "attempt"; id: string }
  | { kind: "notebook"; id: string; blockId?: string };

export type Route =
  | { name: "home" }
  | { name: "practice"; goalId?: string }
  | { name: "settings"; section: Section }
  | { name: "study"; goalId?: string; creating?: boolean }
  | { name: "lesson"; lessonId: string; target?: LessonTarget; connections?: true }
  | { name: "concepts"; conceptId?: string }
  | { name: "bank"; cardId?: string }
  | { name: "assessments"; runId?: string; attemptId?: string }
  | { name: "library"; query: string; filter: SearchFilter }
  | { name: "catalog"; installed: boolean };

/** The Library search page, keeping its query and filter in the address. */
export function libraryPath(query: string, filter: SearchFilter = "all"): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (filter !== "all") params.set("filter", filter);
  const qs = params.toString();
  return qs ? `/library?${qs}` : "/library";
}

export function assessmentRunPath(runId: string, attemptId?: string): string {
  return `/assessments/runs/${encodeURIComponent(runId)}${attemptId ? `?attempt=${encodeURIComponent(attemptId)}` : ""}`;
}

function decodeId(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

export function parseRoute(hash: string): Route {
  if (/^#\/practice(?:\?|$)/.test(hash)) return { name: "practice", goalId: new URLSearchParams(hash.split("?")[1]).get("goal") || undefined };
  const assessment = /^#\/assessments(?:\/runs\/([^/?#]+))?$/.exec(hash.split("?")[0]!);
  if (assessment) {
    const runId = assessment[1] && decodeId(assessment[1]);
    const attemptId = runId && new URLSearchParams(hash.split("?")[1]).get("attempt");
    return { name: "assessments", runId: runId || undefined, ...(attemptId ? { attemptId } : {}) };
  }
  if (hash === "#/catalog" || hash === "#/catalog/installed") {
    return { name: "catalog", installed: hash === "#/catalog/installed" };
  }
  const study = /^#\/study(?:\/([^/?#]+))?$/.exec(hash);
  if (study) {
    if (!study[1]) return { name: "study" };
    if (study[1] === "new") return { name: "study", creating: true };
    const goalId = decodeId(study[1]);
    return goalId ? { name: "study", goalId } : { name: "home" };
  }
  if (/^#\/library\/?(\?|$)/.test(hash)) {
    const query = new URLSearchParams(hash.split("?")[1]);
    const filter = query.get("filter") ?? "all";
    return { name: "library", query: query.get("q") ?? "", filter: (SEARCH_FILTERS as readonly string[]).includes(filter) ? (filter as SearchFilter) : "all" };
  }
  const concept = /^#\/concepts(?:\/([^/?#]+))?\/?$/.exec(hash);
  if (concept) {
    if (!concept[1]) return { name: "concepts" };
    const conceptId = decodeId(concept[1]);
    return conceptId ? { name: "concepts", conceptId } : { name: "home" };
  }
  const bank = /^#\/bank(?:\/([^/?#]+))?\/?$/.exec(hash.split("?")[0]!);
  if (bank) {
    if (!bank[1]) return { name: "bank" };
    const cardId = decodeId(bank[1]);
    return cardId ? { name: "bank", cardId } : { name: "home" };
  }
  const settings = /^#\/settings(?:\/([^/?#]+))?(?:[/?#]|$)/.exec(hash);
  if (settings) {
    const section = settings[1] ?? "models";
    return { name: "settings", section: Object.hasOwn(SECTIONS, section) ? section as Section : "models" };
  }
  const m = /^#\/lessons\/([^/?#]+)/.exec(hash);
  const lessonId = m?.[1] && decodeId(m[1]);
  if (!lessonId) return { name: "home" };
  const query = new URLSearchParams(hash.split("?")[1]);
  const notebook = query.get("notebook");
  const object = query.get("object");
  const message = query.get("message");
  const attempt = query.get("attempt");
  const question = query.get("question");
  const version = Number(query.get("version"));
  const assetHash = query.get("asset");
  const page = Number(query.get("page"));
  const rev = Number(query.get("rev"));
  const start = Number(query.get("start") ?? NaN);
  const end = Number(query.get("end") ?? NaN);
  const at = query.get("at");
  const sequence = Number(at);
  const blockId = query.get("block");
  const target: LessonTarget | undefined = attempt ? { kind: "attempt", id: attempt } : object
    ? { kind: "canvas", id: object, ...(Number.isSafeInteger(rev) && rev >= 1 ? { revision: rev, ...(query.get("citation") === "1" ? { citation: true as const } : {}) } : {}) }
    : notebook ? { kind: "notebook", id: notebook, ...(blockId ? { blockId } : {}) }
    : question && Number.isSafeInteger(version) && version >= 1 ? { kind: "question", id: question, version }
    : message ? { kind: "message", id: message,
      ...(assetHash && /^[a-f0-9]{64}$/.test(assetHash) && Number.isSafeInteger(page) && page >= 0 && page <= MAX_ATTACHMENT_PAGES ? { attachment: { hash: assetHash, page } } : {}),
      ...(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start ? { range: { start, end } } : {}),
      ...(at && Number.isSafeInteger(sequence) && sequence >= 0 ? { canvasSequence: sequence } : {}) }
    : undefined;
  return { name: "lesson", lessonId, target, ...(query.get("connections") === "1" ? { connections: true } : {}) };
}

export function navigate(path: string): void {
  location.hash = path;
}

export function useRoute() {
  const [route, setRoute] = useState(() => ({ route: parseRoute(location.hash), navigation: 0 }));
  useEffect(() => {
    const on = () => {
      const next = parseRoute(location.hash);
      setRoute((previous) => ({ route: next, navigation: previous.navigation + 1 }));
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}
