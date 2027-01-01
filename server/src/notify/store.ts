import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AlertEvent,
  type NotificationSettings,
  type NotificationSettingsChange,
  Notifier,
  PushSubscription,
  SendMode,
} from "@meatspace/shared";
import { z } from "zod";
import type { SpaceState } from "../handover/state";
import { writeJsonFile } from "../json-file";
import { UNKNOWN_DEVICE } from "./device-name";

const Stored = z.object({
  notifier: Notifier.default("device"),
  events: z.partialRecord(AlertEvent, z.boolean()).default({}),
  pushover: z.object({ userKey: z.string().optional(), appToken: z.string().optional() }).default({}),
  /** The spaces whose agents may send their own notifications. */
  senders: z.array(z.string()).default([]),
  sendMode: SendMode.default("some"),
  chats: z.array(z.string()).default([]),
  /** The App's address as the browser last saving these saw it, so a Pushover alert can link to a space. */
  appUrl: z.string().optional(),
  /** The VAPID key pair push alerts are signed with, made on first use. */
  vapid: z.object({ publicKey: z.string(), privateKey: z.string() }).optional(),
  /** The devices that have push on. */
  devices: z
    .array(PushSubscription.extend({ name: z.string().default(UNKNOWN_DEVICE), added: z.string().optional() }))
    .default([]),
});
type Stored = z.infer<typeof Stored>;
/** A device with push on, as stored: its subscription, its name and when it was added. */
export type StoredDevice = Stored["devices"][number];

/**
 * Admin › Notifications and the devices with push on, in `<config>/notifications.json`, which is
 * owner-only: it holds the Pushover keys and the push signing key.
 */
export class NotificationStore {
  private readonly file: string;
  private stored: Stored;

  constructor(configDir: string) {
    this.file = join(configDir, "notifications.json");
    this.stored = Stored.parse(existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {});
  }

  /** The settings as the API shows them, keys masked. Every event is on unless switched off. */
  settings(): NotificationSettings {
    const { notifier, events, pushover, devices, senders, sendMode, chats } = this.stored;
    return {
      notifier,
      events: Object.fromEntries(AlertEvent.options.map((e) => [e, events[e] ?? true])) as Record<AlertEvent, boolean>,
      pushover: { userKey: !!pushover.userKey, appToken: !!pushover.appToken },
      pushDevices: devices.length,
      senders,
      sendMode,
      chats,
    };
  }

  change(
    { notifier, events, pushover, senders, sendMode, chat }: NotificationSettingsChange,
    appUrl?: string,
  ): NotificationSettings {
    this.save((s) => {
      if (notifier) s.notifier = notifier;
      s.events = { ...s.events, ...events };
      for (const key of ["userKey", "appToken"] as const) {
        const value = pushover?.[key];
        if (value !== undefined) s.pushover[key] = value || undefined;
      }
      if (senders) s.senders = [...new Set(senders)];
      if (sendMode) s.sendMode = sendMode;
      if (chat) s.chats = [...s.chats.filter((c) => c !== chat.key), ...(chat.on ? [chat.key] : [])];
      if (appUrl) s.appUrl = appUrl;
    });
    return this.settings();
  }

  /** Whether the user is told of each reply and question of this chat. */
  watches(chat: string): boolean {
    return this.stored.chats.includes(chat);
  }

  /** See handover/state.ts: which of the spaces' chats notify. */
  chatsHandover(): SpaceState<string[]> {
    return {
      schema: z.array(z.string()),
      export: ({ spaces }) => this.stored.chats.filter((id) => spaces.has(id)),
      import: (part, { spaces }) => {
        this.save((s) => {
          s.chats = [...new Set([...s.chats, ...part.filter((id) => spaces.has(id))])];
        });
      },
      drop: ({ spaces }) => {
        this.save((s) => {
          s.chats = s.chats.filter((id) => !spaces.has(id));
        });
      },
    };
  }

  get sendMode(): SendMode {
    return this.stored.sendMode;
  }

  /** See handover/state.ts: which of the spaces may send their own notifications. */
  handover(): SpaceState<string[]> {
    return {
      schema: z.array(z.string()),
      export: ({ spaces }) => {
        const { sendMode, senders } = this.stored;
        if (sendMode === "none") return [];
        return [...spaces].filter((id) => sendMode === "all" || senders.includes(id));
      },
      import: (part, { spaces }) => {
        this.save((s) => {
          s.senders = [...new Set([...s.senders, ...part.filter((id) => spaces.has(id))])];
        });
      },
      drop: ({ spaces }) => {
        this.save((s) => {
          s.senders = s.senders.filter((id) => !spaces.has(id));
        });
      },
    };
  }

  get notifier(): Notifier {
    return this.stored.notifier;
  }

  alerts(event: AlertEvent): boolean {
    return this.settings().events[event];
  }

  /** Both Pushover keys, if both are set. */
  pushoverKeys(): { userKey: string; appToken: string } | undefined {
    const { userKey, appToken } = this.stored.pushover;
    return userKey && appToken ? { userKey, appToken } : undefined;
  }

  get appUrl(): string | undefined {
    return this.stored.appUrl;
  }

  /** The push signing keys, made with `make` the first time. */
  vapid(make: () => { publicKey: string; privateKey: string }) {
    if (!this.stored.vapid) {
      const keys = make();
      this.save((s) => {
        s.vapid = keys;
      });
    }
    return this.stored.vapid as NonNullable<Stored["vapid"]>;
  }

  get devices(): readonly StoredDevice[] {
    return this.stored.devices;
  }

  /** Turns push on for a device called `name`, or renews its subscription. */
  addDevice(device: PushSubscription, name: string, appUrl?: string) {
    this.save((s) => {
      const added = s.devices.find((d) => d.endpoint === device.endpoint)?.added ?? new Date().toISOString();
      s.devices = [...s.devices.filter((d) => d.endpoint !== device.endpoint), { ...device, name, added }];
      if (appUrl) s.appUrl = appUrl;
    });
  }

  removeDevice(endpoint: string) {
    this.save((s) => {
      s.devices = s.devices.filter((d) => d.endpoint !== endpoint);
    });
  }

  private save(edit: (s: Stored) => void) {
    const next = structuredClone(this.stored);
    edit(next);
    writeJsonFile(this.file, next);
    this.stored = next;
  }
}
