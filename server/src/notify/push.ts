import { type PushAlert, type PushDevice, type PushSubscription, pushDeviceId } from "@meatspace/shared";
import { generateVAPIDKeys, sendNotification } from "web-push";
import type { NotificationStore } from "./store";

/** Sends one push message; rejects with the push service's status code on `statusCode` when it refuses. */
export type PushSend = (
  device: PushSubscription,
  payload: string,
  vapid: { subject: string; publicKey: string; privateKey: string },
) => Promise<unknown>;

/** At high urgency: a phone that's asleep holds anything less until it's used again. */
const webPushSend: PushSend = (device, payload, vapidDetails) =>
  sendNotification(device, payload, { vapidDetails, TTL: 24 * 60 * 60, urgency: "high" });

/** A push that didn't go, with the HTTP status that says why. */
export class PushError extends Error {
  constructor(
    message: string,
    readonly status: 409 | 502,
  ) {
    super(message);
  }
}

/** What Send a test sends, through push or Pushover. */
export const TEST_ALERT: PushAlert = { title: "Meatspace", body: "Test alert", url: "/" };

/** Who push messages say they're from when the App's address isn't known yet. */
const FALLBACK_SUBJECT = "mailto:meatspace@localhost";

/** Push alerts to the devices that turned them on (Web Push, signed with the store's VAPID keys). */
export class PushDevices {
  constructor(
    private readonly store: NotificationStore,
    private readonly send: PushSend = webPushSend,
  ) {}

  get publicKey(): string {
    return this.vapid().publicKey;
  }

  /** The devices with push on, by id and name. */
  list(): Promise<PushDevice[]> {
    return Promise.all(
      this.store.devices.map(async ({ endpoint, name, added }) => ({ id: await pushDeviceId(endpoint), name, added })),
    );
  }

  /** Turns push off for the device `id`, e.g. a lost one; it gets no more alerts. */
  async remove(id: string) {
    for (const { endpoint } of this.store.devices)
      if ((await pushDeviceId(endpoint)) === id) this.store.removeDevice(endpoint);
  }

  /** Sends `alert` to every device with push on; a device that fails is logged and the rest still get it. */
  async alert(alert: PushAlert) {
    await Promise.all(
      this.store.devices.map((d) => this.sendTo(d, alert).catch((e: Error) => console.error("push alert:", e.message))),
    );
  }

  /** Sends a test to one device; rejects with a PushError saying why it didn't go. */
  async test(endpoint: string) {
    const device = this.store.devices.find((d) => d.endpoint === endpoint);
    if (!device) throw new PushError("push is off on this device", 409);
    await this.sendTo(device, TEST_ALERT);
  }

  /** Sends to one device; one the push service has dropped (push turned off there, site data cleared) is removed. */
  private async sendTo(device: PushSubscription, alert: PushAlert) {
    const subject = this.store.appUrl?.startsWith("https://") ? this.store.appUrl : FALLBACK_SUBJECT;
    try {
      await this.send(device, JSON.stringify(alert), { subject, ...this.vapid() });
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status !== 404 && status !== 410)
        throw new PushError(`the push service refused it: ${(e as Error).message}`, 502);
      this.store.removeDevice(device.endpoint);
      throw new PushError("the push service dropped this device: turn push on again", 409);
    }
  }

  private vapid() {
    return this.store.vapid(generateVAPIDKeys);
  }
}
