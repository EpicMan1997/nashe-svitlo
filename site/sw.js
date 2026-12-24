/* Network-first HTML and live data. Only versioned UI assets may bypass the network. */
const SHELL_CACHE = "nashe-svitlo-static-v229";
const STATIC = ["./", "./favicon.svg", "./touch-bulb-v2.png", "./manifest.webmanifest", "./pwa-icon-192.svg", "./pwa-icon-512.svg", "./ecoflow.css?v=229", "./ecoflow-live.js?v=229", "./ecoflow.js?v=229"];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.addAll(STATIC)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key.startsWith("nashe-svitlo-static-") && key !== SHELL_CACHE)
        .map(key => caches.delete(key))
    )).then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/data.json") || url.pathname.endsWith("/ecoflow-live-config.json") || url.pathname.endsWith("/ecoflow-snapshot.json")) {
    // Never cache schedules.
    event.respondWith(fetch(request, {cache: "no-store"}));
    return;
  }
  // The public case study never falls back to the real dashboard offline.
  if (url.pathname.startsWith(new URL("case-study/", self.registration.scope).pathname)) return;
  if (request.mode === "navigate") {
    // Keep the installed HTML and its assets together until the next
    // installation succeeds, even if a newer navigation is interrupted.
    const network = fetch(request, {cache: "no-store"});
    const cachedShell = () => caches.match("./", {cacheName: SHELL_CACHE});
    const root = new URL(self.registration.scope);
    const dashboard = url.pathname === root.pathname || url.pathname === root.pathname + "index.html";
    // Prefer fresh HTML. On a stalled connection show the installed shell only.
    // The browser still checks sw.js and every data request remains network-only.
    event.respondWith((async () => {
      let timer;
      try {
        if (!dashboard) return await network;
        const slow = new Promise(resolve => { timer = setTimeout(() => resolve(null), 300); });
        const response = await Promise.race([network, slow]);
        if (response) return response;
        return (await cachedShell().catch(() => null)) || await network;
      } catch {
        return (await cachedShell().catch(() => null)) || Response.error();
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    })());
    return;
  }
  if (url.pathname.endsWith("/ecoflow.css") || url.pathname.endsWith("/ecoflow.js") || url.pathname.endsWith("/ecoflow-live.js")) {
    // Only reuse exact URLs from this installed release. A newer document
    // can arrive before this worker is replaced. Never substitute older JS.
    const current = STATIC.some(path => new URL(path, self.registration.scope).href === url.href);
    event.respondWith((async () => {
      if (current && request.cache !== "reload" && request.cache !== "no-store") {
        const cached = await caches.match(request, {cacheName: SHELL_CACHE}).catch(() => null);
        if (cached) return cached;
      }
      try {
        const response = await fetch(request, {cache: "no-store"});
        if (response.ok && current) {
          const copy = response.clone();
          event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.put(request, copy)));
        }
        return response;
      } catch {
        return (await caches.match(request)) || Response.error();
      }
    })());
    return;
  }
  if (STATIC.some(path => url.pathname.endsWith(path.split("?")[0].slice(1)))) {
    event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
  }
});
