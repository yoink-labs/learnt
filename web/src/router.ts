import { useEffect, useState } from "react";

export type LessonTarget = { kind: "canvas" | "message" | "attempt"; id: string };

export type Route = { name: "home" } | { name: "study"; goalId?: string; creating?: boolean } | { name: "lesson"; lessonId: string; target?: LessonTarget };

export function parseRoute(hash: string): Route {
  const study = /^#\/study(?:\/([^/?#]+))?$/.exec(hash);
  if (study) return study[1] === "new" ? { name: "study", creating: true } : { name: "study", goalId: study[1] ? decodeURIComponent(study[1]) : undefined };
  const m = /^#\/lessons\/([^/?#]+)/.exec(hash);
  if (!m?.[1]) return { name: "home" };
  const query = new URLSearchParams(hash.split("?")[1]);
  const object = query.get("object");
  const message = query.get("message");
  const attempt = query.get("attempt");
  const target: LessonTarget | undefined = attempt ? { kind: "attempt", id: attempt } : object ? { kind: "canvas", id: object } : message ? { kind: "message", id: message } : undefined;
  return { name: "lesson", lessonId: decodeURIComponent(m[1]), target };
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
