// TimberChat used to be a web app with an offline cache. This replaces its service
// worker: it clears the old caches, removes itself, and reloads open tabs so they
// get this page instead of a stale copy of the old app.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
    await self.registration.unregister();
    const windows = await self.clients.matchAll({ type: "window" });
    windows.forEach((client) => client.navigate(client.url));
  })());
});
