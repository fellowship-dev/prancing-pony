self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data.json(); } catch (error) {}
  const room = String(data.room || "");
  const title = data.nick ? String(data.nick).replace("@", "") + (room && !room.startsWith("dm-") ? " in #" + room : "") : "The Prancing Pony";
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const appIsOnScreen = pages.some((page) => page.visibilityState === "visible");
    if (appIsOnScreen) return;
    await self.registration.showNotification(title, {
      body: String(data.body || "").slice(0, 200),
      tag: "pony-" + room,
      icon: "icon-192.png",
      badge: "badge-96.png",
      data: { room },
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const room = (event.notification.data && event.notification.data.room) || "";
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (pages.length) { pages[0].postMessage({ openRoom: room, scope: self.registration.scope }); return pages[0].focus(); }
    return self.clients.openWindow("./?" + (room ? "room=" + encodeURIComponent(room) + "&" : "") + "from=" + encodeURIComponent(self.registration.scope));
  })());
});
