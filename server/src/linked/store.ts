import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LinkAsk, LinkContact, LinkedSpace, LinkGives, LinkOutgoing, LinkSentState } from "@meatspace/shared";
import { z } from "zod";
import { writeJsonFile } from "../json-file";

/** How a link is made (see LinkKind). */
const Way = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("dial"),
    command: z.array(z.string()),
    key: z.string(),
    /** While the other side hasn't approved it: how asking went, and since when. */
    ask: LinkAsk.extend({ at: z.number() }).optional(),
  }),
  /** `line`: the authorized_keys line, where approving the link wrote it. */
  z.object({ kind: z.literal("accept"), key: z.string(), line: z.string().optional() }),
  z.object({ kind: z.literal("client"), machine: z.string() }),
  z.object({ kind: z.literal("asked") }),
]);
export type Way = z.infer<typeof Way>;

/** Who sent: the user, or an agent of one of this Meatspace's spaces, which may do less than one on this machine. */
export const Sender = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }),
  z.object({ kind: z.literal("agent"), space: z.string(), limited: z.boolean() }),
]);
export type Sender = z.infer<typeof Sender>;

export const Sent = z.object({
  id: z.string(),
  /** The space there it went to, or the message from there it answers. */
  space: z.string().optional(),
  replyTo: z.string().optional(),
  text: z.string(),
  by: Sender,
  at: z.string(),
  call: z.string().optional(),
  state: LinkSentState,
  error: z.string().optional(),
});
export type Sent = z.infer<typeof Sent>;

export const Waiting = LinkOutgoing.extend({ call: z.string().optional() });
export type Waiting = z.infer<typeof Waiting>;

export const LinkRecord = z.object({
  /** This Meatspace's own name for it, never anything the other side says. */
  id: z.string(),
  /** The user's name for it. */
  name: z.string(),
  way: Way,
  off: z.boolean().default(false),
  /** Which Meatspace is at the other end, from the first it says. */
  peer: z.string().optional(),
  /** Another one that has turned up in its place, until the user approves it. */
  changed: z.string().optional(),
  gives: LinkGives,
  /** Whether it lets the user here operate its spaces. */
  operate: z.boolean().default(false),
  /** Its spaces that the user here sees. */
  spaces: z.array(LinkedSpace).default([]),
  /** Its spaces that the agents here can message. */
  contacts: z.array(LinkContact).default([]),
  /** For each of its spaces, the reply the user last saw, by when it was finished. */
  seen: z.record(z.string(), z.string()).default({}),
  sent: z.array(Sent).default([]),
  /** For agents' messages, which space's: the id of each, and where its answers go. */
  askers: z.array(z.tuple([z.string(), z.string()])).default([]),
  /** What was collected from it, so it's taken once. `ack`: what it has yet to be told of. */
  taken: z.array(z.string()).default([]),
  ack: z.array(z.string()).default([]),
  /** Of `ack`, what wasn't delivered. */
  refused: z.array(z.string()).default([]),
  /** Where it can't ask (`asked`): what waits for it to collect, and the tool calls that queued it. */
  outbox: z.array(Waiting).default([]),
  calls: z.array(z.tuple([z.string(), z.string()])).default([]),
});
export type LinkRecord = z.infer<typeof LinkRecord>;

/** All a link keeps of the Meatspace at its other end, as it is before there's anything: another one starts so. */
export const nothingYet = () => ({
  operate: false,
  spaces: [],
  contacts: [],
  seen: {},
  sent: [],
  askers: [],
  taken: [],
  ack: [],
  refused: [],
  outbox: [],
  calls: [],
});

/** A Meatspace waiting for the user to approve a link from it. */
export const LinkRequest = z.object({
  id: z.string(),
  peer: z.string(),
  name: z.string(),
  key: z.string(),
  at: z.number(),
});
export type LinkRequest = z.infer<typeof LinkRequest>;

const State = z.object({
  /** This Meatspace, always the same one: what the other sides know it by. */
  self: z.string(),
  links: z.array(LinkRecord),
  requests: z.array(LinkRequest).default([]),
  /** When each space's agent last finished a reply. */
  repliedAt: z.record(z.string(), z.string()),
});
export type State = z.infer<typeof State>;

export const newLinkId = () => `l${randomBytes(5).toString("hex")}`;

/**
 * Nothing for the other side yet. Its level opens no space; once one that does is picked, every space is
 * open unless the user limits it.
 */
export const NOTHING: LinkGives = {
  user: false,
  spaces: "all",
  level: "isolated",
  items: [],
  account: false,
  operate: false,
  loosestMode: "auto",
};

/**
 * What the link a machine gives starts with, instead: that machine's level is the setting, so its answers come back and
 * the agents here can message it, while it can message no space here.
 */
export const MACHINE_GIVES: LinkGives = { ...NOTHING, spaces: [], level: "chat-only" };

export const newRecord = (of: Pick<LinkRecord, "name" | "way"> & Partial<LinkRecord>): LinkRecord =>
  LinkRecord.parse({ id: newLinkId(), gives: NOTHING, ...of });

// What was kept before there were links of their own (task 527): one file for the side that was added as a machine,
// one for the side that added. Read once; they're left as they are, for a build that goes back to them.

const OldServed = z.object({
  id: z.string(),
  by: z.string().optional(),
  contacts: z.array(LinkContact).default([]),
  outbox: z.array(Waiting).default([]),
  calls: z.array(z.tuple([z.string(), z.string()])).default([]),
  repliedAt: z.record(z.string(), z.string()).default({}),
});

const OldPeer = LinkRecord.pick({ seen: true, askers: true, taken: true, ack: true, refused: true }).extend({
  id: z.string().optional(),
  shared: z.array(z.string()).default([]),
  spaces: z.array(LinkedSpace).default([]),
  sent: z.array(Sent).default([]),
});
const OldOthers = z.object({ machines: z.record(z.string(), OldPeer) });

const read = <T>(file: string, schema: z.ZodType<T>): T | undefined =>
  existsSync(file) ? schema.parse(JSON.parse(readFileSync(file, "utf8"))) : undefined;

function fromBefore(dataDir: string): State {
  const served = read(join(dataDir, "linked-served.json"), OldServed);
  const others = read(join(dataDir, "linked.json"), OldOthers);
  const links: LinkRecord[] = [];
  // Whoever added this one's machine had full control of it.
  if (served?.by !== undefined) {
    const { by: peer, contacts, outbox, calls } = served;
    const gives: LinkGives = { ...NOTHING, user: true, spaces: "all", level: "full" };
    links.push(
      newRecord({
        name: "Linked Meatspace",
        way: { kind: "asked" },
        peer,
        gives,
        contacts,
        outbox,
        calls,
      }),
    );
  }
  for (const [machine, { id: peer, shared, spaces, ...kept }] of Object.entries(others?.machines ?? {})) {
    const gives: LinkGives = {
      ...NOTHING,
      user: false,
      spaces: shared as LinkRecord["spaces"][number]["id"][],
      level: "chat-only",
    };
    // Its agents' messages went to any of them.
    const contacts = spaces.map(({ id, name, description }) => ({ id, name, ...(description && { description }) }));
    links.push(newRecord({ name: machine, way: { kind: "client", machine }, peer, gives, spaces, contacts, ...kept }));
  }
  return { self: served?.id ?? randomUUID(), links, requests: [], repliedAt: served?.repliedAt ?? {} };
}

/** `<data>/links.json`, read once and written at every change. */
export class LinkStore {
  private readonly file: string;
  readonly value: State;

  constructor(dataDir: string) {
    this.file = join(dataDir, "links.json");
    const kept = read(this.file, State);
    this.value = kept ?? fromBefore(dataDir);
    // The id is what the other sides know this one by, from the first it's asked.
    if (!kept) this.save();
  }

  save() {
    writeJsonFile(this.file, this.value);
  }
}
