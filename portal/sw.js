// Lets the portal open on a weak connection, without ever holding on to an old version.
// The portal's own files are checked with the server every time they load (a quick
// "nothing changed" when they're current) and come from this cache only when offline.
// Sign-in, leads and site words never touch this cache.
const VERSION = "bt-portal-12";
const SHELL = ["./", "index.html", "app.css", "app.js", "render.js", "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png"];
// Versions from before the app could reload itself after an update.
const OLD_APPS = ["bt-portal-1", "bt-portal-2"];  // later versions reload themselves

self.addEventListener("install", (e) => {
  // cache: "reload" skips the browser's own copy, so the new version is stored, not a stale one.
  e.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    const fromOldApp = keys.some((k) => OLD_APPS.includes(k));
    await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
    // Windows opened by an old version can't reload themselves, so reload them once onto this one.
    // Not awaited: a reload can't load until this activation has finished.
    if (fromOldApp) {
      const wins = await self.clients.matchAll({ type: "window" });
      setTimeout(() => wins.forEach((w) => w.navigate(w.url).catch(() => null)), 0);
    }
  })());
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith("/portal/")) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const fresh = e.request.mode === "navigate"
      ? new Request(url.href, { cache: "no-cache", credentials: "same-origin" })
      : new Request(e.request, { cache: "no-cache" });
    try {
      const r = await fetch(fresh);
      if (r.ok) cache.put(e.request, r.clone());
      return r;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true }))
        || (e.request.mode === "navigate" ? await cache.match("index.html") : undefined)
        || Response.error();
    }
  })());
});

// Lead alerts. The push function sends { title, body, url, tag, vibrate }.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : "" }; }
  // A portal that's already open shows the new lead right away (or as soon as it's looked at).
  const tellOpenPortals = self.clients.matchAll({ type: "window", includeUncontrolled: true })
    .then((wins) => wins.forEach((w) => w.postMessage({ type: "lead-alert", tag: d.tag || "", title: d.title || "" })))
    .catch(() => {});
  e.waitUntil(Promise.all([tellOpenPortals, self.registration.showNotification(d.title || "Better Tym Portal", {
    body: d.body || "",
    tag: d.tag || undefined,
    renotify: Boolean(d.tag),
    vibrate: d.vibrate || [200, 100, 200, 100, 400],
    icon: "icons/icon-192.png",
    badge: "icons/icon-192.png",
    data: { url: d.url || "/portal/#/leads" },
  })]));
});

// Tapping an alert opens the lead: in the portal if it's already open, otherwise in a new window.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "/portal/#/leads", self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = wins.find((w) => w.url.startsWith(self.registration.scope));
    if (open) {
      await open.focus();
      return open.navigate(url).catch(() => null);
    }
    return self.clients.openWindow(url);
  })());
});
