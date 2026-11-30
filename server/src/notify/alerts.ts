import type { AlertEvent, PushAlert } from "@meatspace/shared";
import type { AgentManager } from "../agents/manager";
import type { SpaceStore } from "../spaces/store";
import type { SpaceUpdates } from "../spaces/updates";
import type { Notifier } from "./notifier";
import type { NotificationStore } from "./store";
import type { Watching } from "./watching";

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
}: {
  agents: AgentManager;
  spaces: SpaceStore;
  updates: SpaceUpdates;
  store: NotificationStore;
  notifier: Notifier;
  watching: Watching;
}) {
  const alert = (event: AlertEvent, spaceId: string | undefined, body: string) => {
    if (!spaceId || !spaces.has(spaceId) || !store.alerts(event) || watching.has(spaceId)) return;
    void notifier.notify(spaceAlert(spaces.get(spaceId).name, spaceId, body));
  };
  agents.on((e) => {
    if (e.type === "waiting")
      alert("blocked", agents.get(e.id)?.spaceId, e.text ? `is blocked: ${e.text}` : "is blocked");
    else if (e.type === "crashed") alert("crashed", agents.get(e.id)?.spaceId, "crashed");
  });
  updates.onUpdated((spaceId) => alert("updates", spaceId, "has new updates"));
}

/** An alert about a space, which opens it when tapped. */
const spaceAlert = (name: string, spaceId: string, body: string): PushAlert => ({
  title: name,
  body,
  url: `/s/${encodeURIComponent(spaceId)}`,
});
