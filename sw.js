// StockProfit Service Worker
// Bei jedem Update dieser Version eine höhere Nummer eintragen,
// dann zeigt die App den Hinweis „Neue Version verfügbar“.
const VERSION = "1.5.0";
const CACHE = "stockprofit-" + VERSION;
const SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./script.js",
  "./manifest.webmanifest",
  "./icon-192.webp",
  "./icon-512.webp",
  "./apple-touch-icon.webp",
  "./icon-maskable-512.webp"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(SHELL)).catch(() => {})
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key.startsWith("stockprofit-") && key !== CACHE)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", event => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

// Eigene Dateien: erst Netz (immer die neueste Version), ohne Netz aus dem Zwischenspeicher.
// Supabase und andere Webseiten gehen immer direkt ans Netz und werden nie zwischengespeichert.
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(request, { cache: "no-cache" })
      .then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy));
        }
        return response;
      })
      .catch(() =>
        caches.match(request).then(hit => hit || caches.match("./index.html"))
      )
  );
});
