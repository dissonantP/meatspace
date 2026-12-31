import { z } from "zod";
import { SpaceId } from "./spaces";

/**
 * What an inbox entry is: a brief that starts a sub-agent, a message between agents, a report to a
 * manager, a report Meatspace posted itself because a session crashed or ended a turn it owed
 * a report for without reporting, a briefing for a subscription delivered on a schedule or once
 * enough changes piled up, a scheduled task's prompt, a task run's output, or the user's own message
 * sent while the agent's host was offline, a workflow run now, a message from a script on the host (see the server's script route), one from a handler of the space's Site on
 * another machine, Meatspace starting a task of the tracker that nobody was working on, or a message from the
 * agent of a linked Meatspace (see linked.ts).
 */
export const InboxKind = z.enum([
  "brief",
  "message",
  "report",
  "auto_report",
  "briefing",
  "task",
  "task_output",
  "user",
  "script",
  "workflow",
  "site",
  "tracker",
  "linked",
]);
export type InboxKind = z.infer<typeof InboxKind>;

/**
 * Who said what an entry holds: the user, an agent or Meatspace itself, and where: `here`, or the origin of another
 * machine's or a link's words (the server's agents/off-machine.ts).
 */
export const EntryOrigin = z.object({ by: z.enum(["user", "agent", "meatspace"]), at: z.string() });
export type EntryOrigin = z.infer<typeof EntryOrigin>;
export const HERE = "here";

/** One entry in an agent's inbox. It's delivered to the agent as a prompt, one at a time, between turns. */
export const InboxEntry = z.object({
  id: z.string(),
  /** The session it's for, and its space. */
  to: z.string(),
  toSpace: SpaceId.optional(),
  /** The session that sent it, and its space; null when Meatspace posted it. */
  from: z.string().nullable(),
  fromSpace: SpaceId.optional(),
  /** The link whose user wrote the schedule this is of, operating this Meatspace (see Task.link). */
  link: z.string().optional(),
  /** The other machine its sender is on, if it's not this one. */
  fromHost: z.string().optional(),
  kind: InboxKind,
  /** Every new entry has it; see `originOfEntry` on the server for those from before. */
  origin: EntryOrigin.optional(),
  /** A linked message that a person at the other end wrote, without full access. */
  person: z.boolean().optional(),
  /** A linked message that answers one of this Meatspace's. */
  answers: z.boolean().optional(),
  /** A linked one that's the brief of a worker the other side had made here. */
  brief: z.boolean().optional(),
  /** A linked one: what the other Meatspace gave as the reason something didn't happen, in its own words. */
  theirs: z.boolean().optional(),
  /** For an automatic report, the session it's about. */
  about: z.string().optional(),
  /** For a briefing, the subscription it's for. */
  subscription: z.string().optional(),
  /** For a briefing, the other machines whose agents' words are in it. */
  quotes: z.array(z.string()).optional(),
  /** For a script's message, the name the script gave itself; for a linked one, who sent it, in words. */
  sender: z.string().optional(),
  /** For a linked message: what message_agent takes to answer it. */
  replyTo: z.string().optional(),
  /** For a message from a Site on `fromHost`, its id there, so it isn't delivered twice. */
  idThere: z.string().optional(),
  /** For a task's prompt or output, the task it's from, and its name then. */
  task: z.string().optional(),
  taskName: z.string().optional(),
  /** The user started it themselves (Run now), so its reply always shows, as to a prompt of theirs. */
  byUser: z.boolean().optional(),
  /** For a task's prompt, whether the turn it's delivered in gives its space new updates. */
  showInWhatsNew: z.boolean().optional(),
  text: z.string(),
  /** For the user's own message with a space's preamble on top: what they wrote. */
  wrote: z.string().optional(),
  createdAt: z.iso.datetime(),
  /** When it was delivered; absent while it waits. */
  deliveredAt: z.iso.datetime().optional(),
  /** A brief or message from the recipient's manager that it hasn't reported back on yet. */
  owed: z.boolean().optional(),
  /** For the user's own message: it goes without the briefing that would be on top of it. */
  skipBriefing: z.boolean().optional(),
  /** For the user's own message: its turn runs at low effort (see PromptRequest). */
  fast: z.boolean().optional(),
  /** For the user's own message: it was said in conversation mode (see PromptRequest). */
  conversation: z.boolean().optional(),
  /** The request on the tracker it's about (`task` is the schedule it's from). */
  request: z.string().optional(),
});
export type InboxEntry = z.infer<typeof InboxEntry>;

export const InboxEntryList = z.array(InboxEntry);

/** Whether the user sent it. A `user` entry with a sender is a plain prompt an agent sent as the App does (through its API). */
export const sentByUser = ({ kind, from, byUser }: Pick<InboxEntry, "kind" | "from" | "byUser">) =>
  (kind === "user" && from === null) || byUser === true;

/**
 * An entry for a space's agent as its chat shows it: waiting, in the Queued row, or delivered, as a
 * row in place of its prompt. `fromSpace` is the space whose agent sent it (or, for a report
 * Meatspace posted, the one it's about), if there is one.
 */
export const SpaceInboxEntry = InboxEntry.pick({
  id: true,
  kind: true,
  text: true,
  taskName: true,
  sender: true,
}).extend({
  fromSpace: SpaceId.optional(),
  /** Why delivery failed, on the entry next in line, while it keeps failing. */
  error: z.string().optional(),
  /** It waits for a restart, not for the agent (see RestartWait on the server). */
  held: z.boolean().optional(),
});
export type SpaceInboxEntry = z.infer<typeof SpaceInboxEntry>;

/**
 * An entry delivered to a space's agent, for its chat to show in place of the prompt it went as
 * (whose text it has): who it's from. The user's own messages go as they are, so aren't among them.
 */
export const DeliveredEntry = SpaceInboxEntry.omit({ text: true });
export type DeliveredEntry = z.infer<typeof DeliveredEntry>;

/**
 * An automatic report's text: Meatspace on what the agent `title` (`id`) did, `what` (e.g. "ended its
 * turn without reporting."). Its manager's agent needs the id; `whatOfAutoReport` gives people `what`.
 */
export const autoReportText = (title: string, id: string, what: string) => `${title} (agent ${id}) ${what}`;
export const whatOfAutoReport = (text: string) => {
  const what = text.replace(/^[^\n]*?\(agent [^)\s]+\) /, "");
  return `${what[0]?.toUpperCase() ?? ""}${what.slice(1)}`;
};

/** The start of the prompt an inbox entry is delivered as (see the server's Chain). */
export const inboxPromptStart = (entryId: string) => `[Meatspace inbox, entry ${entryId}]`;

/**
 * What a prompt says when the reply to it stands in for the earlier ones (task 547). The agent is told by it, and the
 * chat goes by it too, so it never takes a reply out of sight that its agent wasn't told it replaces.
 */
export const REPLACES_EARLIER =
  "replaces on their screen everything you've replied since they last wrote, after your own background work too";

/** A prompt's slash command's name, if it starts with one of `commands` (which then takes no briefing). */
export function commandOf(prompt: string, commands: readonly { name: string }[]) {
  const name = /^\/(\S+)/.exec(prompt)?.[1];
  return commands.some((c) => c.name === name) ? name : undefined;
}

/** The id of the inbox entry a prompt delivered, if it delivered one. */
export const inboxEntryOf = (prompt: string) => /^\[Meatspace inbox, entry ([^\]\s]+)\]/.exec(prompt)?.[1];

/** The inbox entries that are another agent's words; a task, a script and the like aren't. */
export const FROM_AGENTS = new Set<InboxKind | undefined>(["brief", "message", "report", "auto_report", "linked"]);
