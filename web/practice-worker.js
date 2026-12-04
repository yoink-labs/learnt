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
    event.respondWith(fetch(request).catch(async () => (await caches.open(key)).match("/")));
  } else if (url.pathname !== "/" && shell.includes(url.pathname)) {
    event.respondWith(caches.open(key).then(async (cache) => (await cache.match(request)) ?? fetch(request)));
  }
});
