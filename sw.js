// Service worker: makes the app installable and lets the shell open offline.
//
// Deliberately conservative. Only the static shell is cached; every Supabase
// request goes to the network, so nobody is ever shown a stale balance or has a
// payment silently swallowed by a cache.

const VERSION = "v2";
const SHELL = "shell-" + VERSION;

const SHELL_FILES = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./config.js",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL)
      .then((cache) => cache.addAll(SHELL_FILES))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Anything that is not our own origin (Supabase, the CDN module) is network
  // only. A cached API response would mean showing a balance that is not real.
  if (url.origin !== self.location.origin) return;

  // Navigations: network first so a deployed update is picked up immediately,
  // falling back to the cached shell when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(SHELL).then((cache) => cache.put("./index.html", copy));
          return response;
        })
        .catch(() => caches.match("./index.html", { ignoreSearch: true }))
    );
    return;
  }

  // Static assets: network first, cache only as the offline fallback.
  //
  // Cache-first would be faster, but it serves the previous app.js and
  // styles.css for one whole load after every deployment -- so the first thing
  // a member sees after an update is the old app, sometimes half-styled. The
  // data all comes from the network anyway, so there is little to gain and a
  // confusing failure mode to lose.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(SHELL).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
