const CACHE_NAME = "webapp-signage-shell-v4";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./themes.html",
  "./signage-sync.js",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png",
  "./favicon-32x32.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Always bypass Service Worker for cross-origin (GitHub API etc.)
  if (url.origin !== self.location.origin) return;

  // Always bypass Service Worker for local server data/API fallback endpoints
  if (
    url.pathname.endsWith("/board.json") ||
    url.pathname.endsWith("/themes.json") ||
    url.pathname.endsWith("/feedback.json") ||
    url.pathname.includes("/api/")
  ) {
    return;
  }

  // Icons / manifest: stale-while-revalidate
  if (/\.(png|svg|ico|webmanifest)$/i.test(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          })
          .catch(() => cached);
        return cached || networkPromise;
      })
    );
    return;
  }

  // HTML / JS shell: network-first so Cloudflare Pages updates apply immediately,
  // with instant offline cache fallback.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const exact = await cache.match(req, { ignoreSearch: true });
        if (exact) return exact;
        if (req.mode === "navigate") {
          return (await cache.match("./index.html")) || Response.error();
        }
        return Response.error();
      })
  );
});
