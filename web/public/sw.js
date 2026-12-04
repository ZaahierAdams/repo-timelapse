// Repo Timelapse service worker: makes the app installable and opens instantly.
// Only this site's own files are cached. Supabase (sign-in and the stats) is a different
// origin and always goes straight to the network, so private data is never stored here.
const CACHE = "rt-shell-v1";
const SHELL = ["./", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;

  // pages: network first (fresh deploys, OAuth ?code= redirects), cached shell when offline
  if (req.mode === "navigate") {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) (await caches.open(CACHE)).put("./", res.clone());
        return res;
      } catch {
        return (await caches.match("./")) ?? Response.error();
      }
    })());
    return;
  }

  // hashed build assets never change: cache first
  if (url.pathname.includes("/assets/") || url.pathname.includes("/icons/")) {
    e.respondWith((async () => {
      const hit = await caches.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
      return res;
    })());
  }
});
