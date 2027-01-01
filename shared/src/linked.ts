import { z } from "zod";
import { MachineLevel } from "./agents";
import { LoosestMode } from "./machines";
import { HttpsOrigin } from "./origin";
import { RequestStatus } from "./requests";
import { SHARED_LIMITS, SharedFile, SharedTypeId } from "./shared-instructions";
import { SpaceState } from "./space-state";
import { SpaceFolderChoice, SpaceId } from "./spaces";

/**
 * Links between Meatspaces. Each side asks the other the same things: over two pipes one side dials (see
 * server/src/linked), or, for a link made by adding a machine, over the connection to that machine's client, on which
 * only the side that added it asks, so what the other one's agents write waits there until it's collected. The path
 * carries the version of what's asked (`/v1`); fields and kinds may be added, and what isn't known is skipped. A
 * restriction is always enforced by the side asked, from its own settings.
 *
 * Each side treats the other's words as untrusted text: capped and cleaned here, where they're read.
 */
export const LINK_PATH = "/v1";

/** A space of a linked Meatspace as this one and its App know it, by both ids: `<link>~<space>`. */
export const linkedId = (link: string, space: string) => `${link}~${space}`;

/**
 * What can be done over a link. It goes up when both sides need a change for it to work, never for an ordinary new
 * version: each side says its own when they sync, and whichever says less is told to update (server/src/linked/level.ts).
 */
export const LINK_LEVEL = 2;

const saidLevel = z.number().int().min(0).max(1_000_000).optional().catch(undefined);

/** Which of a link's two sides needs an update to work with the other. */
export const LinkBehind = z.enum(["them", "us"]);
export type LinkBehind = z.infer<typeof LinkBehind>;

export const LINK_LIMITS = {
  name: 200,
  description: 1000,
  text: 50_000,
  /** A chat's items, and their text together. */
  items: 200,
  chat: 1_000_000,
  spaces: 500,
  /** How many tasks, parts among them, one link puts on this one's board of all spaces. */
  cards: 200,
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

/**
 * Where the other side serves a space's Site over this link: the path alone, which holds the key, and nothing that
 * could lead elsewhere once it's put after the address (the one typed here, else the one it says).
 */
export const LinkSite = z.object({
  path: z.string().regex(/^\/linked-site\/[a-z0-9]{1,32}\/[A-Za-z0-9_-]{1,64}\/\d{1,16}-[0-9a-f]{64}\/$/),
});
export type LinkSite = z.infer<typeof LinkSite>;

/** Where this Meatspace's App opens a linked space's Site; without `url`, where its Sites are isn't known. */
export const LinkedSite = z.object({ url: z.string().optional() });
export type LinkedSite = z.infer<typeof LinkedSite>;

/** A space of the other Meatspace. */
export const LinkedSpace = z.object({
  id: SpaceId,
  parentId: SpaceId.optional().catch(undefined),
  name: peerLine(LINK_LIMITS.name),
  description: peerLine(LINK_LIMITS.description).optional(),
  state: SpaceState.catch("idle"),
  /** Its "needs you" mark. A release from before doesn't say, and can't have it set from here. */
  needsYou: z.boolean().optional().catch(undefined),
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

/**
 * A worker to start on the other Meatspace: its own tree gets a space under `under`, one it shows this one. Whether it
 * may, its folder, mode and role are all for the side asked to decide.
 */
export const LinkStart = z.object({
  under: SpaceId,
  name: peerLine(LINK_LIMITS.name).pipe(z.string().min(1)),
  role: z.string().min(1).max(LINK_LIMITS.name).optional(),
  folder: SpaceFolderChoice.optional(),
  cli: z.string().max(40).optional(),
  /** The permission mode its starter runs in: it gets no looser one. */
  mode: z.string().max(200),
  /** The part of a task it's handed. */
  task: peerLine(500).optional(),
});
export type LinkStart = z.infer<typeof LinkStart>;

/** How a worker asked for over the link came out, or stands: by the id it was asked for with. */
export const LinkMade = z.object({
  space: SpaceId.optional().catch(undefined),
  /** How the task it was handed stands; `gone` once that's no longer there. */
  status: z
    .union([RequestStatus, z.literal("gone")])
    .optional()
    .catch(undefined),
  /** Why it wasn't made, or deleted. */
  error: peerLine(LINK_LIMITS.description).optional().catch(undefined),
  /** Its turn that was to report ended with none: no report is coming. */
  ended: z.enum(["crashed", "failed", "unreported"]).optional().catch(undefined),
  /** Its space is deleted. */
  gone: z.boolean().optional().catch(undefined),
});
export type LinkMade = z.infer<typeof LinkMade>;
const madeByOrder = z.record(z.string(), LinkMade.catch({})).optional().catch(undefined);

/** What waits for the other side: a message to a shared space (`to`), or an answer to one it sent (`replyTo`). */
export const LinkOutgoing = z.object({
  id: LinkId,
  to: SpaceId.optional(),
  replyTo: LinkId.optional(),
  /** `limited` as below; a release from before doesn't say, and then it's taken as limited. */
  from: z.object({ space: SpaceId, name: peerLine(LINK_LIMITS.name), limited: z.boolean().optional() }),
  text: peerText(LINK_LIMITS.text),
  /**
   * A worker to start, briefed with `text`, or one to delete. Neither names `to` nor `replyTo`, so a release from
   * before, which drops these, refuses it rather than deliver it as a message.
   */
  start: LinkStart.optional(),
  remove: SpaceId.optional(),
});
export type LinkOutgoing = z.infer<typeof LinkOutgoing>;

/** One of a newer kind than is understood here: only its id, so it can be refused rather than block what's behind it. */
const LinkUnknown = z.object({ id: LinkId }).transform(({ id }) => ({ id, unknown: true as const }));
const LinkWaiting = z.union([LinkOutgoing, LinkUnknown]);
export type LinkWaiting = z.infer<typeof LinkWaiting>;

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
  /** Whether it takes workers from the side it asks, and how those it was asked for stand. */
  workers: z.boolean().optional().catch(undefined),
  made: madeByOrder,
  level: saidLevel,
});
export type LinkSync = z.input<typeof LinkSync>;

const heardAt = z.iso.datetime().optional().catch(undefined);
/**
 * When a space last had each event that alerts: its agent became blocked, crashed, or finished a turn of the user's
 * with news (the events of notifications.ts; one of a newer kind is skipped). `replied`: finished any turn with news,
 * for a chat the asking user is told of each reply in; a release from before doesn't say it.
 */
export const LinkHappened = z.object({ blocked: heardAt, crashed: heardAt, updates: heardAt, replied: heardAt });
export type LinkHappened = z.infer<typeof LinkHappened>;

export const LinkSynced = z.object({
  /** Which Meatspace answered, always the same one. */
  id: LinkId,
  spaces: known(LinkedSpace, LINK_LIMITS.spaces),
  outbox: known(LinkWaiting, LINK_LIMITS.collect),
  /**
   * The spaces the asker's agents may message there. A release from before links of their own doesn't say: then all
   * of `spaces`.
   */
  contacts: known(LinkContact, LINK_LIMITS.spaces).optional(),
  states: z.record(z.string(), LinkSentState.optional().catch(undefined)).catch({}),
  /**
   * Whether the asker's user may operate the spaces. A release from before may say no and still list them, as it had a
   * switch for that; one from before that doesn't say.
   */
  operate: z.boolean().optional().catch(undefined),
  /** Whether what the asker's user writes is taken; a release from before doesn't say, and takes it if it lists spaces. */
  writes: z.boolean().optional().catch(undefined),
  /** Of each of `spaces`, what has happened there; a release from before doesn't say, so nothing of it alerts. */
  alerts: z.record(z.string(), LinkHappened.catch({})).optional().catch(undefined),
  /** As `LinkSync`'s, the other way round; a release from before says neither, and takes no workers. */
  workers: z.boolean().optional().catch(undefined),
  made: madeByOrder,
  level: saidLevel,
  /**
   * The https address the answerer is reached at, for its Sites; null if it hasn't been reached over https. Said only
   * to a link with full access, and not by a release from before.
   */
  address: z.string().max(300).pipe(HttpsOrigin).nullable().optional().catch(undefined),
});
export type LinkSynced = z.infer<typeof LinkSynced>;

/** A message to one of the other side's spaces (`space`), or in answer to one it sent (`replyTo`). */
export const LinkMessage = z
  .object({
    id: LinkId,
    space: SpaceId.optional(),
    replyTo: LinkId.optional(),
    /** Which Meatspace sends; a release from before links of their own doesn't say. */
    asker: LinkId.optional(),
    text: peerText(LINK_LIMITS.text).pipe(z.string().min(1)),
    from: z.discriminatedUnion("kind", [
      /** The user there, writing from the other Meatspace: taken only if they've let that one's user. */
      z.object({ kind: z.literal("user") }),
      /** An agent; `limited` if it may do less than an agent on its own Meatspace's machine. */
      z.object({ kind: z.literal("agent"), name: peerLine(LINK_LIMITS.name), limited: z.boolean() }),
    ]),
  })
  .refine((m) => m.space !== undefined || m.replyTo !== undefined, "it names no space and no message");
export type LinkMessage = z.infer<typeof LinkMessage>;

export const LinkTaken = z.object({ state: LinkSentState });

/** Asks the other side to start a worker (`start`, briefed with `brief`) now. */
export const LinkStartAsk = z.object({
  id: LinkId,
  asker: LinkId.optional(),
  from: z.object({ name: peerLine(LINK_LIMITS.name) }),
  brief: peerText(LINK_LIMITS.text).pipe(z.string().min(1)),
  start: LinkStart,
});
export type LinkStartAsk = z.input<typeof LinkStartAsk>;
export const LinkStarted = z.object({ space: SpaceId });

/** Asks it to delete a space it made for the asker. */
/** What came of a delete: how what it was stands now. */
export const LinkRemoved = z.object({ made: LinkMade.optional().catch(undefined) });

export const LinkRemoveAsk = z.object({ id: LinkId, asker: LinkId.optional(), space: SpaceId });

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

/** What the other end may take: its item, by the hash of what's in it now, or `gone` once there's no such item. */
export const LinkOfferItem = z.object({
  id: peerLine(SHARED_LIMITS.path + 100),
  type: SharedTypeId,
  name: peerLine(SHARED_LIMITS.path),
  hash: z.string().max(64).optional(),
  gone: z.boolean().optional(),
});
export type LinkOfferItem = z.infer<typeof LinkOfferItem>;

export const LinkOffer = z.object({
  items: known(LinkOfferItem, SHARED_LIMITS.files),
  /** Whether it lends its Claude login. */
  account: z.boolean().catch(false),
});
export type LinkOffer = z.infer<typeof LinkOffer>;

export const LinkItemAsk = z.object({ id: z.string().max(SHARED_LIMITS.path + 100) });
export const LinkItemFiles = z.object({ files: z.array(SharedFile).max(SHARED_LIMITS.files) });

// What the App is given of the links.

/**
 * How a link is made: this side dials the other, the other dials this one, or it's one a machine gave (`client`: this
 * one added the other's machine; `asked`: the other added this one's).
 */
export const LinkKind = z.enum(["dial", "accept", "client", "asked"]);
export type LinkKind = z.infer<typeof LinkKind>;

/** Whether a link at this level lets the agents at the other end start messaging spaces here. */
export const opensSpaces = (level: MachineLevel) => level === "chat-only" || level === "full";

/** What the other side of a link gets from this one. */
export const LinkGives = z.object({
  /** Which spaces show in the other's sidebar, and can be read, written to and messaged, as far as `level` lets. */
  spaces: z.union([z.literal("all"), z.array(SpaceId).max(LINK_LIMITS.spaces)]),
  /** How far what comes over the link counts here, whether a person or an agent there wrote it. */
  level: MachineLevel,
  /** Which of this Meatspace's own items it may take (instructions, skills and so on), one by one. */
  items: z
    .array(z.string().max(SHARED_LIMITS.path + 100))
    .max(SHARED_LIMITS.files)
    .default([]),
  /** Whether it may be lent the Claude login of this machine. */
  account: z.boolean().default(false),
  /** The loosest permission mode it can switch to or approve here, which nothing said over the link changes. */
  loosestMode: LoosestMode.default("auto"),
  /**
   * Whether its user can open and type into terminals here, on top of full access: nothing asks before what runs in
   * one, whatever the loosest mode.
   */
  terminals: z.boolean().default(false),
  /**
   * Whether its agents can have workers started here, on top of full access: agents there then start agents here, which
   * run what they're told.
   */
  workers: z.boolean().default(false),
});

export type LinkGives = z.infer<typeof LinkGives>;

/** What a side that dials has asked of the other: to approve the link there. */
export const LinkAsk = z.object({
  /** `waiting` for the other side's user; `gone`: rejected or expired; `failed`: SSH didn't get the request there. */
  state: z.enum(["waiting", "gone", "failed"]),
  error: z.string().optional(),
});
export type LinkAsk = z.infer<typeof LinkAsk>;

export const LinkInfo = z.object({
  id: z.string(),
  name: z.string(),
  kind: LinkKind,
  /** Turned off, it gives and takes nothing. */
  on: z.boolean(),
  /** Whether the other side can be asked to approve it: it's dialled by ssh. */
  canAsk: z.boolean().optional(),
  /** For a dialled link that isn't approved on the other side yet. */
  ask: LinkAsk.extend({ code: z.string() }).optional(),
  /** Its line in `~/.ssh/authorized_keys` was written here, and is taken out with it. */
  wroteLine: z.boolean().optional(),
  /** Whether it answered the last time it was asked, or has asked lately. */
  reachable: z.boolean(),
  /** Whether the other end has ever connected: until it has, the link is still being set up. */
  joined: z.boolean(),
  /** Which Meatspace is at the other end, from the first it said: two links can lead to the same one. */
  peer: z.string().optional(),
  error: z.string().optional(),
  /** Another Meatspace than before is at the other end: it gets nothing until the user approves it. */
  changed: z.boolean(),
  /** For a `dial` link: the public key the other side is told. */
  key: z.string().optional(),
  /** For an `accept` link: the line the user adds to this account's ~/.ssh/authorized_keys. */
  line: z.string().optional(),
  /** For a `dial` or `accept` link: the command that reaches the other side, or serves it. */
  command: z.array(z.string()).optional(),
  gives: LinkGives,
  /** Whether it lets this one operate its spaces: full access. */
  operate: z.boolean(),
  /** Whether it takes what this one's user writes in them. */
  writes: z.boolean(),
  /** Whether what happens in its spaces alerts the user here; off until they turn it on. */
  notify: z.boolean(),
  /** The https address the user typed for the other side's Sites, which wins over the one it says. */
  sitesAddress: z.string().optional(),
  /** The one the other side says; null: it hasn't been reached over https; absent: it hasn't said. */
  saidAddress: z.string().nullable().optional(),
  /** Its release doesn't say what happens there, so nothing of it can alert. */
  cannotNotify: z.boolean().optional(),
  behind: LinkBehind.optional(),
  /** The names of the spaces its agents made here, which stay if it's removed. */
  made: z.array(z.string()).default([]),
  /** How many messages wait to go there. */
  waiting: z.number().int(),
  /** Its spaces that the user here sees. */
  spaces: z.array(LinkedSpace.extend({ unread: z.boolean() })),
});
export type LinkInfo = z.infer<typeof LinkInfo>;
export const LinkInfos = z.array(LinkInfo);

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

const LinkName = z.string().trim().min(1, "a link needs a name").max(60);
/** An ssh public key, one line. */
export const PublicKey = z
  .string()
  .trim()
  .regex(
    /^ssh-ed25519 [A-Za-z0-9+/=]{40,200}( [\w.@-]{1,100})?$/,
    "paste the whole key, which starts with ssh-ed25519",
  );

/** A Meatspace asking to link with this one, until the user approves or rejects it. */
export const LinkRequestInfo = z.object({
  id: z.string(),
  /** What it calls itself: its words. */
  name: z.string(),
  /** Short, from its key: the asking side shows the same. */
  code: z.string(),
  /** A link there already is with that Meatspace, by name. */
  already: z.string().optional(),
});
export type LinkRequestInfo = z.infer<typeof LinkRequestInfo>;
export const LinkRequestInfos = z.array(LinkRequestInfo);

export const NewLink = z.discriminatedUnion("kind", [
  /** This side dials: `command` reaches the other, e.g. ssh and where to. */
  z.object({ kind: z.literal("dial"), name: LinkName, command: z.array(z.string().min(1).max(1000)).min(1).max(50) }),
  /** The other side dials, with the key it gave. */
  z.object({ kind: z.literal("accept"), name: LinkName, key: PublicKey }),
]);
export type NewLink = z.infer<typeof NewLink>;

/** Typed by the user; empty takes it away, leaving the one the other side says. */
// An origin has nothing that case changes: `HTTPS://Host` is taken as it's meant.
export const LinkSitesAddress = z.union([z.literal(""), z.string().trim().toLowerCase().pipe(HttpsOrigin)]);

// Strict, so a tab from a build before, whose settings meant other things, is refused rather than half read.
export const LinkChange = z
  .object({
    name: LinkName,
    on: z.boolean(),
    notify: z.boolean(),
    sitesAddress: LinkSitesAddress,
    gives: z.strictObject(LinkGives.shape),
  })
  .partial();
export type LinkChange = z.infer<typeof LinkChange>;
