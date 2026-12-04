import { useEffect, useState } from "react";

export type LessonTarget = { kind: "canvas" | "message"; id: string };

export type Route = { name: "home" } | { name: "lesson"; lessonId: string; target?: LessonTarget };

export function parseRoute(hash: string): Route {
  const m = /^#\/lessons\/([^/?#]+)/.exec(hash);
  if (!m?.[1]) return { name: "home" };
  const query = new URLSearchParams(hash.split("?")[1]);
  const object = query.get("object");
  const message = query.get("message");
  const target: LessonTarget | undefined = object ? { kind: "canvas", id: object } : message ? { kind: "message", id: message } : undefined;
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
