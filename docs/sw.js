// The Prancing Pony's service worker. Its one job is to show a notification
// when the inn pushes a mention to a phone or browser whose page is closed.
// It caches nothing and reads nothing.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data.json(); } catch (error) {}
  const room = String(data.room || "");
  const title = data.nick ? String(data.nick).replace("@", "") + (room ? " in #" + room : "") : "The Prancing Pony";
  event.waitUntil((async () => {
    // The app is on screen: the line is already in front of the person.
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (pages.some((page) => page.visibilityState === "visible")) return;
    await self.registration.showNotification(title, {
      body: String(data.body || "").slice(0, 200),
      tag: "pony-" + room,
      icon: "icon-192.png",
      badge: "badge-96.png", // a plain white mark on clear; phones tint it
      data: { room },
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const room = (event.notification.data && event.notification.data.room) || "";
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (pages.length) { pages[0].postMessage({ openRoom: room }); return pages[0].focus(); }
    return self.clients.openWindow("./" + (room ? "?room=" + encodeURIComponent(room) : ""));
  })());
});
