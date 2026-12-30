// Meatspace's service worker, registered on every load so the App can be installed (main.tsx): it shows
// push alerts, and a tap opens the alert's page. Whether an alert is sent at all (e.g. not about a space
// you're looking at) is the server's call (server/src/notify/alerts.ts).

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });

self.addEventListener("push", (event) => {
  const alert = event.data?.json() ?? {};
  let url = new URL(alert.url ?? "/", self.location.origin).href;
  // An outside address can't be one of the App's own, under whatever name this device knows it.
  if (alert.external && new URL(url).origin === self.location.origin) url = new URL("/", url).href;
  event.waitUntil(
    self.registration.showNotification(alert.title ?? "Meatspace", {
      body: alert.body,
      data: { url },
      // A tag of its own: pushes sharing one (e.g. the same url) replace each other, and Chrome can
      // swap the earlier one in place without showing or sounding a new one.
      tag: crypto.randomUUID(),
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { url } = event.notification.data;
  // Another site, or a space's Site page (by itself, not on the App's Site tab), opens beside the App, which
  // stays where it is. At once: the tap allows it only briefly.
  const { origin, pathname } = new URL(url);
  if (origin !== self.location.origin || pathname.startsWith("/site/"))
    return event.waitUntil(self.clients.openWindow(url));
  event.waitUntil(
    (async () => {
      // A Site page open by itself is no App window: it couldn't move there.
      const open = (await windows()).find((w) => !new URL(w.url).pathname.startsWith("/site/"));
      if (!open) return self.clients.openWindow(url);
      // The App moves there itself, keeping its state (see web/src/admin/push.ts).
      open.postMessage({ type: "open", url });
      return open.focus();
    })(),
  );
});
