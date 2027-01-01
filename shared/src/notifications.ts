import { z } from "zod";

/** Where alerts go: Pushover, or the push notifications of every device that has them on. */
export const Notifier = z.enum(["pushover", "device"]);
export type Notifier = z.infer<typeof Notifier>;

/** The space events that can send an alert, each with its own switch. */
export const AlertEvent = z.enum(["blocked", "crashed", "updates"]);
export type AlertEvent = z.infer<typeof AlertEvent>;

export const SendMode = z.enum(["all", "some", "none"]);
export type SendMode = z.infer<typeof SendMode>;

/**
 * Admin › Notifications as the API returns it. Pushover's keys never come back: only whether
 * each is set.
 */
export const NotificationSettings = z.object({
  notifier: Notifier,
  events: z.record(AlertEvent, z.boolean()),
  pushover: z.object({ userKey: z.boolean(), appToken: z.boolean() }),
  /** How many devices have push on. */
  pushDevices: z.number(),
  /** The spaces whose agents may send their own notifications (`POST /api/notifications/send`); none by default. */
  senders: z.array(z.string()),
  /** Whether every space (all), none (none) or only the `senders` (some) may send their own notifications. */
  sendMode: SendMode,
  /**
   * The chats that notify with each reply and question, whatever `events` says: space ids, and `linkedId`s for a
   * linked Meatspace's spaces.
   */
  chats: z.array(z.string()),
});
export type NotificationSettings = z.infer<typeof NotificationSettings>;

/**
 * A change to Admin › Notifications. A Pushover key is replaced by a new value, cleared by "", and
 * left as it is when absent.
 */
export const NotificationSettingsChange = z.object({
  notifier: Notifier.optional(),
  events: z.partialRecord(AlertEvent, z.boolean()).optional(),
  pushover: z
    .object({ userKey: z.string().trim().max(100).optional(), appToken: z.string().trim().max(100).optional() })
    .optional(),
  /** Replaces the spaces that may send their own notifications; only the user can set it. */
  senders: z.array(z.string()).optional(),
  /** Only the user can set it. */
  sendMode: SendMode.optional(),
  /** Turns one chat's notifications on or off; only the user can. */
  chat: z.object({ key: z.string().min(1).max(200), on: z.boolean() }).optional(),
});
export type NotificationSettingsChange = z.infer<typeof NotificationSettingsChange>;

/** A browser's push subscription (PushSubscription.toJSON()), which the server sends alerts to. */
export const PushSubscription = z.object({
  endpoint: z.url({ protocol: /^https$/ }),
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
});
export type PushSubscription = z.infer<typeof PushSubscription>;

/** A device with push on, as Admin › Notifications lists it (never its subscription). */
export const PushDevice = z.object({
  id: z.string(),
  /** Its browser and system, e.g. "Firefox on Android", as it said when push was turned on. */
  name: z.string(),
  /** When push was turned on there (ISO), if known. */
  added: z.string().optional(),
});
export type PushDevice = z.infer<typeof PushDevice>;

/** A device's id: a hash of its push endpoint, so the browser can tell which listed device it is. */
export async function pushDeviceId(endpoint: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(hash).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Names one device's subscription, e.g. to send it a test. */
export const PushEndpoint = z.object({ endpoint: z.string() });

/** The VAPID public key a browser subscribes with. */
export const PushKey = z.object({ publicKey: z.string() });

/** What a push alert carries: shown as a notification, and `url` opens on a tap. */
export const PushAlert = z.object({
  title: z.string(),
  body: z.string(),
  url: z.string(),
  /** `url` is an outside address given by an agent that may open no other page of Meatspace. */
  external: z.boolean().optional(),
});
export type PushAlert = z.infer<typeof PushAlert>;

/** A push notification an allowed space's agent sends itself: `url` (a path in the App, e.g. a site page, or a full address) opens on a tap. */
export const AgentNotification = z.object({
  title: z.string().min(1),
  body: z.string().min(1),
  url: z.string().default("/"),
});
