import { Notifier } from "./notifier";
import { PushDevices, type PushSend } from "./push";
import type { pushoverSend } from "./pushover";
import { NotificationStore } from "./store";
import { Watching } from "./watching";

/** What Admin › Notifications edits, the spaces being watched, and what alerts are sent through. */
export type Notifications = { store: NotificationStore; push: PushDevices; notifier: Notifier; watching: Watching };

/** Notifications kept in `configDir`; tests swap the senders for fakes. */
export function notificationsFor(
  configDir: string,
  senders: { push?: PushSend; pushover?: typeof pushoverSend } = {},
): Notifications {
  const store = new NotificationStore(configDir);
  const push = new PushDevices(store, senders.push);
  return { store, push, notifier: new Notifier(store, push, senders.pushover), watching: new Watching() };
}
