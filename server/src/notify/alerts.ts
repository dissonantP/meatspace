import { type AlertEvent, type LinkBehind, linkedId, type PushAlert } from "@meatspace/shared";
import type { AgentManager } from "../agents/manager";
import { RateLimit } from "../agents/off-machine";
import type { LinkNews } from "../linked/heard";
import type { SpaceStore } from "../spaces/store";
import type { SpaceUpdates } from "../spaces/updates";
import type { Notifier } from "./notifier";
import type { NotificationStore } from "./store";
import type { Watching } from "./watching";

const SAYS: Record<AlertEvent, string> = { blocked: "is blocked", crashed: "crashed", updates: "has new updates" };

/** The most characters Pushover takes in a title. */
const TITLE_MAX = 250;

/**
 * The one place that decides what notifies: an alert when a space becomes blocked (its agent asks a
 * question or for permission), crashes, or gets new updates, for each event whose switch is on, unless
 * someone is looking at that space. The notifier only delivers it.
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
  happened?: (spaceId: string, event: AlertEvent) => void;
}) {
  const alert = (event: AlertEvent, spaceId: string | undefined, body: string) => {
    if (!spaceId || !spaces.has(spaceId) || watching.has(spaceId)) return;
    happened(spaceId, event);
    if (!store.alerts(event)) return;
    void notifier.notify(spaceAlert(spaces.get(spaceId).name, spaceId, body));
  };
  agents.on((e) => {
    if (e.type === "waiting")
      alert("blocked", agents.get(e.id)?.spaceId, e.text ? `${SAYS.blocked}: ${e.text}` : SAYS.blocked);
    else if (e.type === "crashed") alert("crashed", agents.get(e.id)?.spaceId, SAYS.crashed);
  });
  updates.onUpdated((spaceId) => alert("updates", spaceId, SAYS.updates));
}

/**
 * Alerts for what happens in the spaces of linked Meatspaces, under the same switches, each marked first with the
 * user's name for the link. The other end only says which space and which event: the words are these, but for the
 * space's name. Each link may set off only so many, whatever it says.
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
  return ({ link, space, event }: LinkNews) => {
    // The App watches a linked space by both ids.
    if (!store.alerts(event) || watching.has(linkedId(link.id, space.id)) || !limit.allow(link.id)) return;
    const url = `/linked/${encodeURIComponent(link.id)}/${encodeURIComponent(space.id)}`;
    const title = Array.from(`${link.name}: ${space.name}`).slice(0, TITLE_MAX).join("");
    void notifier.notify({ title, body: SAYS[event], url });
  };
}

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
