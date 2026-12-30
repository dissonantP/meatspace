import { type EntryOrigin, HERE, type InboxEntry, sentByUser } from "@meatspace/shared";

/**
 * Who said what an entry holds, and where. The one place that reads entries from before they said so, which named at
 * most the other machine (`fromHost`).
 */
export function originOfEntry(
  entry: Pick<InboxEntry, "origin" | "kind" | "from" | "byUser" | "fromHost" | "replyTo">,
): EntryOrigin {
  if (entry.origin) return entry.origin;
  const agent = entry.from !== null || entry.kind === "site" || (entry.kind === "linked" && !!entry.replyTo);
  const by = sentByUser(entry) ? "user" : agent ? "agent" : "meatspace";
  return { by, at: entry.fromHost ?? HERE };
}

/** The origin of an entry's words if they were said elsewhere than on Meatspace's own machine. */
export function saidElsewhere(entry: Parameters<typeof originOfEntry>[0]): string | undefined {
  const { at } = originOfEntry(entry);
  return at === HERE ? undefined : at;
}
