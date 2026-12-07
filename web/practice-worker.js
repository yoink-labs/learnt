const key = "__PRACTICE_CACHE__";
const shell = "__PRACTICE_FILES__";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(key).then((cache) =>
    cache.addAll(shell.map((path) => new Request(path, { cache: "reload" })))
  ).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((name) => name.startsWith("learnt-shell-") && name !== key).map((name) => caches.delete(name)))
  ).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && url.pathname === "/") {
    const fallback = async () => (await caches.open(key)).match("/");
    event.respondWith(fetch(request).then(async (response) => {
      return [502, 503, 504].includes(response.status) ? (await fallback()) ?? response : response;
    }, fallback));
  } else if (url.pathname !== "/" && shell.includes(url.pathname)) {
    event.respondWith(caches.open(key).then(async (cache) => (await cache.match(request)) ?? fetch(request)));
  }
});
