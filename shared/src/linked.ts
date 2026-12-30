import { z } from "zod";
import { SpaceState } from "./space-state";
import { SpaceId } from "./spaces";

/**
 * One Meatspace linked to another: the one that added the other's machine asks, the other answers, over the
 * connection to that machine's client. Nothing is asked the other way: what the other one's agents write waits
 * there until it's collected. The path carries the version of what's asked (`/v1`); fields and kinds may be added,
 * and what isn't known is skipped.
 *
 * Each side treats the other's words as untrusted text: capped and cleaned here, where they're read.
 */
export const LINK_PATH = "/v1";

export const LINK_LIMITS = {
  name: 200,
  description: 1000,
  text: 50_000,
  /** A chat's items, and their text together. */
  items: 200,
  chat: 1_000_000,
  spaces: 500,
  /** How much of what waits is collected at once, and the most of it there is. */
  collect: 20,
  waiting: 200,
};

/** Without control and format characters (bidirectional overrides among them), but for newlines and tabs. */
const clean = (text: string, max: number) =>
  text
    .replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, "")
    .slice(0, max)
    .trim();

export const peerLine = (max: number) => z.string().transform((s) => clean(s.replace(/\s+/g, " "), max));
export const peerText = (max: number) => z.string().transform((s) => clean(s, max));

/** A list of which only what's understood is taken, and no more than `max`. */
const known = <T extends z.ZodType>(item: T, max: number) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((all) =>
      all.slice(0, max).flatMap((one) => {
        const read = item.safeParse(one);
        return read.success ? [read.data as z.output<T>] : [];
      }),
    );

/** The ids of messages between linked Meatspaces. */
export const LinkId = z.string().regex(/^[A-Za-z0-9-]{1,64}$/);

/** A space of the other Meatspace. */
export const LinkedSpace = z.object({
  id: SpaceId,
  parentId: SpaceId.optional().catch(undefined),
  name: peerLine(LINK_LIMITS.name),
  description: peerLine(LINK_LIMITS.description).optional(),
  state: SpaceState.catch("idle"),
  /** When its agent last finished a reply. */
  repliedAt: z.iso.datetime().optional().catch(undefined),
});
export type LinkedSpace = z.infer<typeof LinkedSpace>;

/** A space shared with the other Meatspace, which its agents can message. */
export const LinkContact = z.object({
  id: SpaceId,
  name: peerLine(LINK_LIMITS.name),
  description: peerLine(LINK_LIMITS.description).optional(),
});
export type LinkContact = z.infer<typeof LinkContact>;

/** What waits for the other side: a message to a shared space (`to`), or an answer to one it sent (`replyTo`). */
export const LinkOutgoing = z.object({
  id: LinkId,
  to: SpaceId.optional(),
  replyTo: LinkId.optional(),
  from: z.object({ space: SpaceId, name: peerLine(LINK_LIMITS.name) }),
  text: peerText(LINK_LIMITS.text),
});
export type LinkOutgoing = z.infer<typeof LinkOutgoing>;

/** How a message sent to the other side stands: `waiting` to get there, `failed` to, or what that side says. */
export const LinkSentState = z.enum(["waiting", "queued", "delivered", "answered", "failed"]);
export type LinkSentState = z.infer<typeof LinkSentState>;

export const LinkSync = z.object({
  /** Which Meatspace asks, always the same one. */
  id: LinkId,
  contacts: known(LinkContact, LINK_LIMITS.spaces),
  /** What was taken from the outbox, to be dropped there. */
  ack: known(LinkId, 100),
  /** Of those, what wasn't taken and never will be: whoever wrote it is told. */
  refused: known(LinkId, 100),
  /** What waits there that can't be taken yet, so it isn't offered in place of what can. */
  holding: known(LinkId, LINK_LIMITS.waiting),
  /** Messages sent earlier whose state is wanted. */
  track: known(LinkId, 100),
});
export type LinkSync = z.input<typeof LinkSync>;

export const LinkSynced = z.object({
  /** Which Meatspace answered, always the same one. */
  id: LinkId,
  spaces: known(LinkedSpace, LINK_LIMITS.spaces),
  outbox: known(LinkOutgoing, LINK_LIMITS.collect),
  states: z.record(z.string(), LinkSentState.optional().catch(undefined)).catch({}),
});
export type LinkSynced = z.infer<typeof LinkSynced>;

/** A message to one of the other side's spaces. */
export const LinkMessage = z.object({
  id: LinkId,
  space: SpaceId,
  text: peerText(LINK_LIMITS.text).pipe(z.string().min(1)),
  from: z.discriminatedUnion("kind", [
    /** The user, who has full control of the Meatspace it goes to. */
    z.object({ kind: z.literal("user") }),
    /** An agent; `limited` if it may do less than an agent on its own Meatspace's machine. */
    z.object({ kind: z.literal("agent"), name: peerLine(LINK_LIMITS.name), limited: z.boolean() }),
  ]),
});
export type LinkMessage = z.infer<typeof LinkMessage>;

export const LinkTaken = z.object({ state: LinkSentState });

/** One entry of a space's chat: the user's message, the agent's reply, a message from another, or a note. */
export const LinkChatItem = z.object({
  kind: z.enum(["you", "agent", "from", "note"]),
  at: z.iso.datetime(),
  from: peerLine(LINK_LIMITS.name).optional(),
  text: peerText(LINK_LIMITS.text),
});
export type LinkChatItem = z.infer<typeof LinkChatItem>;

export const LinkChat = z.object({
  items: known(LinkChatItem, LINK_LIMITS.items),
  /** What the space's agent asks of the user there, while it does. */
  waiting: peerLine(LINK_LIMITS.description).optional(),
});
export type LinkChat = z.infer<typeof LinkChat>;

// What the App is given of the linked Meatspaces.

export const LinkedMachine = z.object({
  machine: z.string(),
  /** Whether it answered the last time it was asked. */
  reachable: z.boolean(),
  /** The user's spaces that its Meatspace's agents can message. */
  shared: z.array(SpaceId),
  spaces: z.array(LinkedSpace.extend({ unread: z.boolean() })),
});
export type LinkedMachine = z.infer<typeof LinkedMachine>;
export const LinkedMachines = z.array(LinkedMachine);

export const LinkedSpaceChat = LinkChat.extend({
  space: LinkedSpace,
  reachable: z.boolean(),
  /** Why the chat couldn't be read just now. */
  error: z.string().optional(),
  /** What was sent from here that isn't in the chat there yet. */
  pending: z.array(z.object({ id: z.string(), text: z.string(), state: LinkSentState, error: z.string().optional() })),
});
export type LinkedSpaceChat = z.infer<typeof LinkedSpaceChat>;

const TOO_LONG = `A message can be at most ${LINK_LIMITS.text.toLocaleString("en-US")} characters`;
export const SendLinked = z.object({ text: z.string().trim().min(1).max(LINK_LIMITS.text, TOO_LONG) });
export const ShareSpaces = z.object({ spaces: z.array(SpaceId).max(LINK_LIMITS.spaces) });
