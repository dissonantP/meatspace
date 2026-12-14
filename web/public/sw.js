// Meatspace's service worker, registered on every load so the App can be installed (main.tsx): it shows
// push alerts, and a tap opens the alert's space. Whether an alert is sent at all (e.g. not about a space
// you're looking at) is the server's call (server/src/notify/alerts.ts).

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });

self.addEventListener("push", (event) => {
  const alert = event.data?.json() ?? {};
  const url = new URL(alert.url ?? "/", self.location.origin).href;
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
  event.waitUntil(
    (async () => {
      const [open] = await windows();
      if (!open) return self.clients.openWindow(url);
      // The App moves there itself, keeping its state (see web/src/admin/push.ts).
      open.postMessage({ type: "open", url });
      return open.focus();
    })(),
  );
});
