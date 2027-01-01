import {
  type AlertEvent,
  type LinkBehind,
  type LinkChat,
  type LinkHappened,
  linkedId,
  type PushAlert,
} from "@meatspace/shared";
import type { AgentManager } from "../agents/manager";
import { RateLimit } from "../agents/off-machine";
import type { LinkNews } from "../linked/heard";
import type { SpaceStore } from "../spaces/store";
import type { SpaceUpdates } from "../spaces/updates";
import { excerpt } from "./excerpt";
import type { Notifier } from "./notifier";
import type { NotificationStore } from "./store";
import type { Watching } from "./watching";

const SAYS: Record<AlertEvent, string> = { blocked: "is blocked", crashed: "crashed", updates: "has new updates" };

/** The most characters Pushover takes in a title. */
const TITLE_MAX = 250;

/**
 * The one place that decides what notifies: an alert when a space becomes blocked (its agent asks a
 * question or for permission), crashes, or gets new updates, unless someone is looking at that space.
 * For a chat the user turned notifications on for, every time, with the start of what was replied;
 * for any other, when the event's switch is on, and updates only from the user's own turns. The
 * notifier only delivers it.
 */
export function sendAlerts({
  agents,
  spaces,
  updates,
  store,
  notifier,
  watching,
  happened = () => undefined,
}: {
  agents: AgentManager;
  spaces: SpaceStore;
  updates: SpaceUpdates;
  store: NotificationStore;
  notifier: Notifier;
  watching: Watching;
  /** Each event nobody here is looking at, whatever its switch says, for the links to pass on. */
  happened?: (spaceId: string, ...events: (keyof LinkHappened)[]) => void;
}) {
  const unwatched = (spaceId: string | undefined): spaceId is string =>
    !!spaceId && spaces.has(spaceId) && !watching.has(spaceId);
  const notify = (spaceId: string, body: string) =>
    void notifier.notify(spaceAlert(spaces.get(spaceId).name, spaceId, body));
  const alert = (event: "blocked" | "crashed", spaceId: string | undefined, question?: string) => {
    if (!unwatched(spaceId)) return;
    happened(spaceId, event);
    const watched = store.watches(spaceId);
    if (!watched && !store.alerts(event)) return;
    if (event === "crashed") notify(spaceId, SAYS.crashed);
    else if (watched) notify(spaceId, asks(question));
    else notify(spaceId, question ? `${SAYS.blocked}: ${question}` : SAYS.blocked);
  };
  agents.on((e) => {
    if (e.type === "waiting") alert("blocked", agents.get(e.id)?.spaceId, e.text);
    else if (e.type === "crashed") alert("crashed", agents.get(e.id)?.spaceId);
  });
  updates.onUpdated((spaceId, { fromUser, reply }) => {
    if (!unwatched(spaceId)) return;
    happened(spaceId, "replied", ...(fromUser ? (["updates"] as const) : []));
    if (store.watches(spaceId)) notify(spaceId, excerpt(reply ?? "") || SAYS.updates);
    else if (fromUser && store.alerts("updates")) notify(spaceId, SAYS.updates);
  });
}

/**
 * Alerts for what happens in the spaces of linked Meatspaces, by the same rules, each marked first with the
 * user's name for the link. The words are these, but for the space's name and, for a chat with notifications on,
 * the start of what's read from it. Each link may set off only so many, whatever it says.
 */
export function linkedAlerts({
  store,
  notifier,
  watching,
}: {
  store: NotificationStore;
  notifier: Notifier;
  watching: Watching;
}) {
  const limit = new RateLimit();
  return async ({ link, space, events, since }: LinkNews, read: () => Promise<LinkChat>) => {
    // The App watches a linked space by both ids.
    const chat = linkedId(link.id, space.id);
    if (watching.has(chat)) return;
    const url = `/linked/${encodeURIComponent(link.id)}/${encodeURIComponent(space.id)}`;
    const title = Array.from(`${link.name}: ${space.name}`).slice(0, TITLE_MAX).join("");
    const notify = (body: string) => void notifier.notify({ title, body, url });
    if (!store.watches(chat)) {
      if (!link.notify) return;
      for (const event of events)
        if (event !== "replied" && store.alerts(event) && limit.allow(link.id)) notify(SAYS[event]);
      return;
    }
    if (!limit.allow(link.id)) return;
    const body = await saidThere(events, since, read);
    if (body) notify(body);
  };
}

/**
 * What a linked chat's one notification says. A reply is quoted only if it's newer than the last one heard of:
 * the other end doesn't pass on every turn's words, and then there's nothing to say, unless this one's user asked.
 */
async function saidThere(
  events: LinkNews["events"],
  since: string | undefined,
  read: () => Promise<LinkChat>,
): Promise<string | undefined> {
  if (events.includes("crashed")) return SAYS.crashed;
  const chat = await read().catch(() => undefined);
  if (events.includes("blocked")) return asks(chat?.waiting);
  const reply = chat?.items.findLast((i) => i.kind === "agent");
  if (chat && since && !(reply && reply.at > since)) return events.includes("updates") ? SAYS.updates : undefined;
  return excerpt(reply?.text ?? "") || SAYS.updates;
}

/** What a chat with notifications on says of a question. */
const asks = (question: string | undefined) => {
  const asked = excerpt(question ?? "");
  return asked ? `${SAYS.blocked}: ${asked}` : SAYS.blocked;
};

/**
 * An alert that one side of a link needs an update to work with the other, which opens where that's done: on the other
 * Meatspace if the user has typed its address, else the link's settings, which say how. The words are all this side's.
 */
export const behindAlerts =
  (notifier: Notifier) =>
  ({ name, sitesAddress }: { name: string; sitesAddress?: string | undefined }, side: LinkBehind) => {
    const settings = `/admin/links/${encodeURIComponent(name)}`;
    const update = side === "us" ? "/admin/overview" : sitesAddress && `${sitesAddress}/admin/overview`;
    const body =
      side === "them"
        ? "Needs an update to work with this Meatspace"
        : "This Meatspace needs an update to work with it";
    void notifier.notify({ title: Array.from(name).slice(0, TITLE_MAX).join(""), body, url: update || settings });
  };

/** An alert about a space, which opens it when tapped. */
const spaceAlert = (name: string, spaceId: string, body: string): PushAlert => ({
  title: name,
  body,
  url: `/s/${encodeURIComponent(spaceId)}`,
});
