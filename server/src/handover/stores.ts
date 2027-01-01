import type { ActivityLog } from "../activity/log";
import type { Registry } from "../agents/registry";
import type { InboxStore } from "../chain/inbox";
import type { SpaceDescriptions } from "../chain/space-descriptions";
import type { SpaceSummaries } from "../chain/space-summaries";
import type { Subscriptions } from "../chain/subscriptions";
import type { FlowUses } from "../flows/uses";
import type { NotificationStore } from "../notify/store";
import type { NeedsYou } from "../spaces/needs-you";
import type { PinsSetting } from "../spaces/pins";
import type { SpaceStore } from "../spaces/store";
import type { SpaceUpdates } from "../spaces/updates";
import type { Tasks } from "../tasks/tasks";
import type { Library } from "./library";
import type { Handed, SpaceState } from "./state";

/** Everything that keeps something of a space. */
export type Stores = {
  library: Library;
  spaces: SpaceStore;
  sessions: Registry;
  activity: ActivityLog;
  /** The tracker's and the briefings' own. */
  requests: { handover: InstanceType<typeof import("../requests/store").RequestStore>["handover"] };
  closures: { handover: InstanceType<typeof import("../chain/closures").Closures>["handover"] };
  tasks: Tasks;
  subscriptions: Subscriptions;
  updates: SpaceUpdates;
  uses: FlowUses;
  follows: FlowUses;
  descriptions: SpaceDescriptions;
  summaries: SpaceSummaries;
  senders: NotificationStore;
  /** The chats that notify. */
  chats: { handover: () => ReturnType<NotificationStore["chatsHandover"]> };
  needsYou: NeedsYou;
  pins: PinsSetting;
  inbox: InboxStore;
};

/**
 * In the order they're taken: the spaces first, which others need to be there, and the inboxes last, as what waits in
 * them is delivered. The library is here to be exported: the taker writes it before all of these (its import does
 * nothing).
 */
export const ORDER = [
  "library",
  "spaces",
  "sessions",
  "activity",
  "requests",
  "closures",
  "tasks",
  "subscriptions",
  "updates",
  "uses",
  "follows",
  "descriptions",
  "summaries",
  "senders",
  "chats",
  "needsYou",
  "pins",
  "inbox",
] as const;

// biome-ignore lint/suspicious/noExplicitAny: each store's part is its own shape.
export const statesOf = (stores: Stores): [(typeof ORDER)[number], SpaceState<any>][] =>
  ORDER.map((name) => [name, stores[name].handover()]);

/** What's handed with the spaces: their agents, and the logs of every one they've had and of their schedules. */
export function handedWith(stores: Stores, spaces: ReadonlySet<string>): Handed {
  const sessions = new Set(stores.sessions.list().flatMap((r) => (r.spaceId && spaces.has(r.spaceId) ? [r.id] : [])));
  const logs = new Set(sessions);
  for (const id of stores.activity.sessions()) if (ofSpaces(stores.activity.events(id), spaces)) logs.add(id);
  for (const t of stores.tasks.list()) if (spaces.has(t.spaceId)) logs.add(`task-${t.id}`);
  return { spaces, sessions, logs };
}

/** Whether a log is of an agent of one of the spaces. */
export const ofSpaces = (events: { type: string; spaceId?: string | undefined }[], spaces: ReadonlySet<string>) =>
  events.some((e) => e.type === "session_created" && e.spaceId !== undefined && spaces.has(e.spaceId));
