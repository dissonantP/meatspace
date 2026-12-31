import { AlertEvent, type LinkedSpace, type LinkSynced } from "@meatspace/shared";
import type { LinkRecord } from "./store";

/** Something that happened in a space of a linked Meatspace since it was last asked. */
export type LinkNews = { link: { id: string; name: string }; space: LinkedSpace; event: AlertEvent };

/** By an id the other end says, which may be `constructor` or the like. */
const own = <T>(record: Record<string, T> | undefined, id: string): T | undefined =>
  record && Object.hasOwn(record, id) ? record[id] : undefined;

/**
 * Keeps what the other end says has happened in its spaces, and returns what's new of it, for a link the user has
 * turned alerts on for. A space first heard of only sets where its events start, so nothing from before is alerted:
 * not when a link is made, nor when a space is first shown.
 *
 * `answered`: the spaces where a message of this one's user has just been answered. That's new updates there too, as
 * below full access the other end doesn't count it as a turn of its own user's; at full access it says both, once here.
 */
export function heardNews(
  link: LinkRecord,
  { spaces, alerts }: Pick<LinkSynced, "spaces" | "alerts">,
  answered: ReadonlySet<string> = new Set(),
): LinkNews[] {
  const before = link.heard;
  if (!alerts) {
    link.heard = undefined;
    return [];
  }
  link.heard = Object.fromEntries(spaces.map((s) => [s.id, { ...own(before, s.id), ...own(alerts, s.id) }]));
  if (!link.notify) return [];
  return spaces.flatMap((space) => {
    const was = own(before, space.id);
    if (!was) return [];
    return AlertEvent.options
      .filter((event) => {
        const at = own(alerts, space.id)?.[event];
        if (event === "updates" && answered.has(space.id)) return true;
        // One answered while this side couldn't ask needs nobody any more.
        return at && at !== was[event] && (event !== "blocked" || space.state === "blocked");
      })
      .map((event) => ({ link: { id: link.id, name: link.name }, space, event }));
  });
}
