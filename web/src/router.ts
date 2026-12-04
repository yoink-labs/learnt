import { useEffect, useState } from "react";
import { SEARCH_FILTERS, type SearchFilter } from "@learnt/protocol";

/** Where to land in a lesson. A canvas target found by search names the revision it was found at (S14). */
export type LessonTarget = { kind: "canvas" | "message" | "attempt" | "notebook"; id: string; revision?: number };

export type Route =
  | { name: "home" }
  | { name: "study"; goalId?: string; creating?: boolean }
  | { name: "lesson"; lessonId: string; target?: LessonTarget }
  | { name: "bank"; cardId?: string }
  | { name: "library"; query: string; filter: SearchFilter };

/** The Library search page, keeping its query and filter in the address. */
export function libraryPath(query: string, filter: SearchFilter = "all"): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (filter !== "all") params.set("filter", filter);
  const qs = params.toString();
  return qs ? `/library?${qs}` : "/library";
}

function decodeId(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

export function parseRoute(hash: string): Route {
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
  const bank = /^#\/bank(?:\/([^/?#]+))?\/?$/.exec(hash.split("?")[0]!);
  if (bank) {
    if (!bank[1]) return { name: "bank" };
    const cardId = decodeId(bank[1]);
    return cardId ? { name: "bank", cardId } : { name: "home" };
  }
  const m = /^#\/lessons\/([^/?#]+)/.exec(hash);
  const lessonId = m?.[1] && decodeId(m[1]);
  if (!lessonId) return { name: "home" };
  const query = new URLSearchParams(hash.split("?")[1]);
  const object = query.get("object");
  const message = query.get("message");
  const notebook = query.get("notebook");
  const attempt = query.get("attempt");
  const rev = Number(query.get("rev"));
  const target: LessonTarget | undefined = attempt ? { kind: "attempt", id: attempt } : object
    ? { kind: "canvas", id: object, ...(Number.isSafeInteger(rev) && rev >= 1 ? { revision: rev } : {}) }
    : notebook ? { kind: "notebook", id: notebook } : message ? { kind: "message", id: message } : undefined;
  return { name: "lesson", lessonId, target };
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
