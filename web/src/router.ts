import { useEffect, useState } from "react";

export type LessonTarget = { kind: "canvas" | "message" | "attempt"; id: string };

export type Route = { name: "home" } | { name: "study"; goalId?: string; creating?: boolean } | { name: "lesson"; lessonId: string; target?: LessonTarget } | { name: "bank"; cardId?: string };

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
  const attempt = query.get("attempt");
  const target: LessonTarget | undefined = attempt ? { kind: "attempt", id: attempt } : object ? { kind: "canvas", id: object } : message ? { kind: "message", id: message } : undefined;
  return { name: "lesson", lessonId, target };
}

export function navigate(path: string): void {
  location.hash = path;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}
