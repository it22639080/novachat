/* global self, URL */
// Push only. Never cache authenticated pages or API responses.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
function notificationTarget(value) {
  try {
    const url = new URL(typeof value === "string" ? value : "/notifications", self.location.origin);
    return url.origin === self.location.origin && url.pathname === "/notifications" ? url.pathname + url.search : "/notifications";
  } catch { return "/notifications"; }
}
self.addEventListener("push", event => {
  let data = {};
  try { data = event.data?.json() || {}; } catch { /* Always show a visible fallback. */ }
  const target = notificationTarget(data.url);
  event.waitUntil(self.registration.showNotification("NovaChat AI", {
    body: "New workspace activity. Open NovaChat to view your notifications.",
    icon: "/icons/icon-192.png", badge: "/icons/icon-192.png",
    tag: typeof data.tag === "string" ? data.tag.slice(0, 100) : "novachat-activity",
    data: { url: target }
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL(notificationTarget(event.notification.data?.url), self.location.origin);
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const client = windows.find(item => new URL(item.url).origin === self.location.origin);
    if (client) { await client.navigate(target.href); return client.focus(); }
    return self.clients.openWindow(target.href);
  })());
});
