import { useEffect, useState } from "react";

export type Route = { name: "home" } | { name: "lesson"; lessonId: string };

export function parseRoute(hash: string): Route {
  const m = /^#\/lessons\/([^/?#]+)/.exec(hash);
  return m?.[1] ? { name: "lesson", lessonId: decodeURIComponent(m[1]) } : { name: "home" };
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
