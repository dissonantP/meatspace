import { PushDevice, PushKey, pushDeviceId } from "@meatspace/shared";
import { api, postJson, putJson } from "../api";
import { keepingNav, navigate, parse, siteRoute } from "../route";

/** Push on this device: a service worker (public/sw.js) and the browser's push subscription. */

const DEVICES = "/api/notifications/push/devices";

/** Whether this browser can get push notifications here (they need HTTPS, or localhost). */
export const pushSupported = () => isSecureContext && "serviceWorker" in navigator && "PushManager" in window;

const registration = () => navigator.serviceWorker.register("/sw.js");

/** Registers the service worker on every load, which also makes the App installable; push stays off until turned on. */
export function registerWorker() {
  if (isSecureContext && "serviceWorker" in navigator)
    registration().catch((e) => console.warn("No service worker, so the App can't be installed:", e));
}

export const pushDevices = async () => PushDevice.array().parse(await (await api(DEVICES)).json());

/** Turns push off for a listed device, e.g. a lost one. */
export const removePushDevice = (id: string) => api(`${DEVICES}/${encodeURIComponent(id)}`, { method: "DELETE" });

/** This device's push subscription and its id in the list; null while push is off here. */
export type OwnDevice = { sub: PushSubscription; id: string } | null;

/**
 * This device's subscription and id, if the server still lists it among `devices`; none while push
 * is off. One the server dropped (removed from the list, or by the push service) is unsubscribed,
 * so push shows as off here and a removed device stays removed.
 */
export async function ownListedSubscription(devices: PushDevice[]): Promise<OwnDevice> {
  // Push is on here only with a subscription; the worker alone is registered on every load.
  const sub = await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
  if (!sub) return null;
  const id = await pushDeviceId(sub.endpoint);
  if (devices.some((d) => d.id === id)) return { sub, id };
  await sub.unsubscribe();
  return null;
}

/** Asks for permission, subscribes and tells the server; rejects with why if the browser refuses. */
export async function turnPushOn(): Promise<PushSubscription> {
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error("Notifications are blocked for this site in the browser's settings");
  const { publicKey } = PushKey.parse(await (await api("/api/notifications/push/key")).json());
  const sub = await (await registration()).pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: publicKey,
  });
  await putJson(DEVICES, sub.toJSON());
  return sub;
}

export async function turnPushOff(sub: PushSubscription) {
  await removePushDevice(await pushDeviceId(sub.endpoint));
  await sub.unsubscribe();
}

export const testPush = (sub: PushSubscription) => postJson("/api/notifications/push/test", { endpoint: sub.endpoint });

/** Opens the url of an alert tapped while the App is open (the service worker asks). */
export function followAlertTaps() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent) => {
    if (e.data?.type !== "open" || typeof e.data.url !== "string") return;
    const url = new URL(e.data.url);
    if (url.origin !== location.origin) return;
    const site = siteRoute(url.href);
    // Only the App's own views are routes; anything else is a page the server serves.
    if (site) navigate(keepingNav(site));
    else if (/^\/(s|admin|debug)(\/|$)/.test(url.pathname) || url.pathname === "/")
      navigate(parse(url.pathname + url.search));
    else location.assign(url.href);
  });
}
