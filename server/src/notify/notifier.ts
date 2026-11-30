import type { PushAlert } from "@meatspace/shared";
import { type PushDevices, TEST_ALERT } from "./push";
import { PushoverError, pushoverSend } from "./pushover";
import type { NotificationStore } from "./store";

/** Sends alerts through the default notifier, and Pushover's test. */
export class Notifier {
  constructor(
    private readonly store: NotificationStore,
    private readonly push: PushDevices,
    private readonly pushover = pushoverSend,
  ) {}

  /** Sends `alert` the way the settings say; a failure is logged, never thrown. */
  async notify(alert: PushAlert) {
    try {
      if (this.store.notifier === "device") await this.push.alert(alert);
      else await this.sendPushover(alert);
    } catch (e) {
      console.error("alert:", (e as Error).message);
    }
  }

  /** A test through Pushover; rejects with why it failed. */
  testPushover(): Promise<void> {
    return this.sendPushover(TEST_ALERT);
  }

  private async sendPushover(alert: PushAlert) {
    const keys = this.store.pushoverKeys();
    if (!keys) throw new PushoverError("Pushover needs both its user key and app token");
    const base = this.store.appUrl;
    await this.pushover(keys, { ...alert, url: base ? new URL(alert.url, base).href : alert.url });
  }
}
