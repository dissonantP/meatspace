import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LinkAsk,
  LinkContact,
  LinkedSpace,
  LinkGives,
  LinkHappened,
  LinkMade,
  LinkOutgoing,
  LinkSentState,
  LinkStart,
  MachineLevel,
} from "@meatspace/shared";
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
  /** A worker to start there, briefed with `text`, or the space there to delete (see workers.ts). */
  start: LinkStart.optional(),
  remove: z.string().optional(),
});
export type Sent = z.infer<typeof Sent>;

export const Waiting = LinkOutgoing.extend({ call: z.string().optional() });
export type Waiting = z.infer<typeof Waiting>;

/**
 * A link kept from before it had one level, when its user (`user`, and `operate` to approve and change things too) was
 * set apart from its agents (`level`, `spaces`): where the two differ, the stricter of them. One made to a machine never
 * had a user to set, so it keeps what its agents got.
 */
function fromPeopleAndAgents(kept: unknown): unknown {
  const { way, gives } = (kept ?? {}) as { way?: { kind?: string }; gives?: Record<string, unknown> };
  if (!gives || !("user" in gives)) return kept;
  const { user, operate, loosestMode, ...rest } = gives;
  if (way?.kind === "client") return { ...(kept as object), gives: { ...rest, loosestMode } };
  const agents = MachineLevel.options.indexOf(rest.level as MachineLevel);
  const people = MachineLevel.options.indexOf(user === true && operate === true ? "full" : "chat-only");
  return {
    ...(kept as object),
    gives: {
      ...rest,
      level: MachineLevel.options[Math.min(agents, people)],
      ...(user !== true && { spaces: [] }),
      // With operating off the loosest mode wasn't shown: one chosen earlier doesn't come into force unseen.
      loosestMode: operate === false && loosestMode === "bypassPermissions" ? "auto" : loosestMode,
    },
  };
}

/** A worker the other side's agents had made here: the space, under `under`, or why none. */
export const Made = z.object({
  order: z.string(),
  under: z.string(),
  space: z.string().optional(),
  /** The task it was handed. */
  request: z.string().optional(),
  /** The folder of a shared space it was given, or a worktree of: it shows while that's still shared. */
  within: z.string().optional(),
  error: z.string().optional(),
  /** How its turn ended with no report. */
  ended: LinkMade.shape.ended,
});
export type Made = z.infer<typeof Made>;

/** A worker the agent of the space `by` asked the other side for. */
export const Asked = z.object({
  order: z.string(),
  by: z.string(),
  name: z.string(),
  /** Its space there, once made. */
  space: z.string().optional(),
  /** The task here that stands for the part it was handed. */
  part: z.string().optional(),
  /** The tool call that asked, which asks once. */
  call: z.string().optional(),
  /** Its agent was told it's still being made, so it's told how that came out. */
  tell: z.boolean().optional(),
  /** It has reported, or is known not to: the asker isn't waiting on it. */
  settled: z.boolean().optional(),
  /** Its space there is deleted. */
  gone: z.boolean().optional(),
});
export type Asked = z.infer<typeof Asked>;

const Kept = z.object({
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
  /** Whether what happens in its spaces alerts the user here; only they turn it on. */
  notify: z.boolean().default(false),
  /** What it last said has happened in each of its spaces, so each is alerted once; none from a release before. */
  heard: z.record(z.string(), LinkHappened).optional(),
  /** Where the other side's Sites are, as the user here typed it. */
  sitesAddress: z.string().optional(),
  /** Where it last said it is reached (see `LinkSynced`). */
  saidAddress: z.string().nullable().optional(),
  /** Counts up when what this link lets reach here gets narrower: addresses of Sites given before then end. */
  sitesEpoch: z.number().int().default(0),
  /** Whether it lets the user here operate its spaces. */
  operate: z.boolean().default(false),
  /** Whether it takes what the user here writes there. */
  writes: z.boolean().default(true),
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
  made: z.array(Made).default([]),
  workers: z.array(Asked).default([]),
  /** Whether it takes workers from here, as it last said. */
  takesWorkers: z.boolean().default(false),
  /** The other side's level, as it last said (see level.ts). */
  level: z.number().optional(),
  /** For each side that was found behind, this one's level when the user was told, so they're told once. */
  told: z.object({ them: z.number(), us: z.number() }).partial().optional(),
});
export const LinkRecord = z.preprocess(fromPeopleAndAgents, Kept);
export type LinkRecord = z.infer<typeof Kept>;

/** All a link keeps of the Meatspace at its other end, as it is before there's anything: another one starts so. */
export const nothingYet = () => ({
  notify: false,
  sitesAddress: undefined,
  saidAddress: undefined,
  heard: undefined,
  operate: false,
  writes: true,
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
  made: [],
  workers: [],
  takesWorkers: false,
  // Not `told`: the other end can have this reset by saying it's another Meatspace, and mustn't be told of again.
  level: undefined,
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
  /** When each space here last had each event that alerts, for the links that show it. */
  happened: z.record(z.string(), LinkHappened).default({}),
});
export type State = z.infer<typeof State>;

export const newLinkId = () => `l${randomBytes(5).toString("hex")}`;

/** Nothing for the other side yet: no space shows there until one is picked. */
export const NOTHING: LinkGives = {
  spaces: [],
  level: "chat-only",
  items: [],
  account: false,
  loosestMode: "auto",
  terminals: false,
  workers: false,
};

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

const OldPeer = Kept.pick({ seen: true, askers: true, taken: true, ack: true, refused: true }).extend({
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
    // It had full control of the agents' side, and none of the user's approvals to give.
    const gives: LinkGives = { ...NOTHING, spaces: "all", level: "chat-only" };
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
    const gives: LinkGives = { ...NOTHING, spaces: shared as LinkRecord["spaces"][number]["id"][] };
    // Its agents' messages went to any of them.
    const contacts = spaces.map(({ id, name, description }) => ({ id, name, ...(description && { description }) }));
    links.push(newRecord({ name: machine, way: { kind: "client", machine }, peer, gives, spaces, contacts, ...kept }));
  }
  const repliedAt = served?.repliedAt ?? {};
  return { self: served?.id ?? randomUUID(), links, requests: [], repliedAt, happened: {} };
}

/** `<data>/links.json`, read once and written at every change. */
export class LinkStore {
  private readonly file: string;
  readonly value: State;

  constructor(dataDir: string) {
    this.file = join(dataDir, "links.json");
    // A build from before can't read what this one writes: what it had is left beside it, once.
    const before = `${this.file}.before-552`;
    if (existsSync(this.file) && !existsSync(before)) copyFileSync(this.file, before);
    const kept = read(this.file, State);
    this.value = kept ?? fromBefore(dataDir);
    // The id is what the other sides know this one by, from the first it's asked.
    if (!kept) this.save();
  }

  save() {
    writeJsonFile(this.file, this.value);
  }
}
