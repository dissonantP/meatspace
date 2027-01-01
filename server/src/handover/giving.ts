import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentSession,
  HandoverGrant,
  type HandoverGrantRequest,
  type HandoverName,
  type HandoverPick,
  type HandoverPicked,
  HandoverScope,
  HOME_SPACE_ID,
  type MachineLevel,
  SpaceId,
} from "@meatspace/shared";
import { z } from "zod";
import { hostOf, isMeatspaceHost } from "../agents/off-machine";
import { writeJsonFile } from "../json-file";
import { HOST_KEY, LinkedError, type Links } from "../linked/links";
import { BUNDLE_VERSION, type Bundle, type HandoverAsk, MOST_BUNDLE, timeZone } from "./bundle";
import { handedWith, type Stores, statesOf } from "./stores";

/** How long a grant is good for. */
const GOOD_MS = 60 * 60_000;

const Kept = HandoverGrant.extend({
  /** What was picked, to see at the pull that it still names the same spaces. */
  pick: z.object({ space: SpaceId, scope: HandoverScope }),
  applied: z.boolean().optional(),
});
type Kept = z.infer<typeof Kept>;

export type GivingOptions = {
  dataDir: string;
  links: Links;
  stores: Stores;
  agents: {
    list(): AgentSession[];
    sleepNow(id: string): Promise<unknown>;
    holdForMove(spaces: readonly string[], to: string, doing?: string): () => void;
  };
  terminals: () => Promise<readonly { id: string; spaceId: string }[]>;
  closeTerminal: (id: string) => Promise<unknown>;
  connected: (host: string) => boolean;
  levelOf: (host: string) => MachineLevel;
  /** Whether the space is being moved to another machine now. */
  moving?: (spaceId: string) => boolean;
  now?: () => number;
};

/**
 * The side that hands spaces over. A grant the user makes names them; the other end of that link pulls them, which
 * holds them still; writing `committed` here is what moves them. Kept in `<data>/handover-grants.json`, so a restart
 * holds them again. Until it has committed, the grant can be given up, and everything goes on as it was.
 */
export class Giving {
  private readonly file: string;
  private grants: Kept[];
  private readonly releases = new Map<string, () => void>();
  private timer: NodeJS.Timeout | undefined;
  private started = false;
  /** The grants a pull is being answered for: none of them is committed meanwhile. */
  private readonly pulling = new Set<string>();

  constructor(private readonly opts: GivingOptions) {
    this.file = join(opts.dataDir, "handover-grants.json");
    this.grants = existsSync(this.file) ? z.array(Kept).parse(JSON.parse(readFileSync(this.file, "utf8"))) : [];
    opts.stores.spaces.holdBy((id) => {
      const grant = this.grants.find((g) => g.state !== "offered" && g.spaces.some((s) => s.id === id));
      if (!grant) return undefined;
      const name = grant.spaces.find((s) => s.id === id)?.name;
      return `${name} ${grant.state === "frozen" ? "is being" : "was"} handed to ${grant.to}`;
    });
    // The other side finishes over the link: without it, neither would have the spaces to use.
    opts.links.keepWhile((link) => {
      this.expire();
      const open = this.grants.find((g) => g.link === link && (g.state === "frozen" || g.state === "committed"));
      if (!open) return undefined;
      return open.state === "frozen"
        ? `Cancel the hand-over to ${open.to} first`
        : `${open.to} hasn't confirmed the hand-over yet: the link stays until it has`;
    });
    opts.links.on("removed", ({ id }) => this.withdraw(id, "offered"));
    // Another Meatspace at the other end: what was offered to the one before, and not yet committed, isn't its to take.
    opts.links.on("replaced", ({ id }) => this.withdraw(id, "offered", "frozen"));
    opts.links.on("approved", (link) => link.changed !== HOST_KEY && this.withdraw(link.id, "offered", "frozen"));
  }

  /** Before anything starts an agent or delivers to one: holds what was held when the server stopped. */
  holdAll() {
    for (const grant of this.grants) if (grant.state !== "offered") this.hold(grant);
  }

  /** Once every store is there: finishes a commit that was cut off, and from now on answers the other end. */
  start() {
    this.holdAll();
    for (const grant of this.grants) {
      if ((grant.state === "committed" || grant.state === "done") && !grant.applied) this.apply(grant);
    }
    this.timer = setInterval(() => this.expire(), 60_000);
    this.timer.unref();
    this.started = true;
  }

  stop() {
    clearInterval(this.timer);
  }

  list(): HandoverGrant[] {
    this.expire();
    return this.grants.map(({ applied: _, pick: __, ...grant }) => grant);
  }

  /** `list`, and what terminals are open in those still to be taken. */
  async listed(): Promise<HandoverGrant[]> {
    return Promise.all(
      this.list().map(async (grant) =>
        grant.state === "offered" || grant.state === "frozen"
          ? { ...grant, terminals: (await this.terminalsIn(grant.spaces)).map((t) => t.space) }
          : grant,
      ),
    );
  }

  async pick(picked: HandoverPick): Promise<HandoverPicked> {
    const found = this.spacesOf(picked);
    return { ...found, terminals: (await this.terminalsIn(found.spaces)).map((t) => t.space) };
  }

  private async terminalsIn(spaces: readonly HandoverName[]) {
    const byId = new Map(spaces.map((s) => [s.id, s]));
    return (await this.opts.terminals()).flatMap(({ id, spaceId }) => {
      const space = byId.get(spaceId);
      return space ? [{ id, space }] : [];
    });
  }

  /** Ends the terminals open in the spaces of a grant that's still to be taken. */
  async closeTerminals(id: string) {
    const grant = this.must(id);
    if (grant.state !== "offered" && grant.state !== "frozen") return;
    for (const terminal of await this.terminalsIn(grant.spaces)) await this.opts.closeTerminal(terminal.id);
  }

  /** `but`: the grant whose own spaces aren't in its way. */
  private spacesOf({ space, scope }: HandoverPick, but?: string): Omit<HandoverPicked, "terminals"> {
    const { spaces } = this.opts.stores;
    const { settings } = spaces.get(space);
    const host = hostOf(settings);
    const ids =
      scope === "below"
        ? [...spaces.subtree(space)]
        : spaces.list().flatMap((s) => (hostOf(s.settings) === host ? [s.id] : []));
    const picked = ids.filter((id) => id !== HOME_SPACE_ID).map((id) => ({ id, name: spaces.get(id).name }));
    const problems: string[] = [];
    if (ids.includes(HOME_SPACE_ID)) problems.push(`${spaces.get(HOME_SPACE_ID).name} can't be handed over`);
    const here: string[] = [];
    for (const { id, name } of picked) {
      const on = hostOf(spaces.get(id).settings);
      if (isMeatspaceHost(on)) here.push(name);
      else if (on !== host) problems.push(`${name} is on ${on}, not ${host}: all must be on one machine`);
      if (this.grants.some((g) => g.id !== but && g.spaces.some((s) => s.id === id)))
        problems.push(`${name} is already offered or handed over`);
    }
    if (here.length) problems.push(`Move to the other Meatspace's machine first: ${here.join(", ")}`);
    return { spaces: picked, ...(!isMeatspaceHost(host) && { machine: host }), problems };
  }

  async grant({ link: linkId, closeTerminals, ...pick }: HandoverGrantRequest): Promise<HandoverGrant> {
    this.expire();
    const link = this.linked(linkId);
    const { spaces, problems } = this.spacesOf(pick);
    if (problems.length) throw new LinkedError(problems.join("; "), 409);
    if (this.grants.some((g) => g.link === linkId && (g.state === "offered" || g.state === "frozen")))
      throw new LinkedError(`spaces are offered to ${link.name} already: cancel that first`, 409);
    const grant: Kept = {
      id: randomUUID(),
      link: linkId,
      to: link.name,
      spaces,
      pick,
      state: "offered",
      expiresAt: new Date(this.time() + GOOD_MS).toISOString(),
    };
    this.grants.push(grant);
    this.save();
    if (closeTerminals) await this.closeTerminals(grant.id);
    const { pick: _, ...made } = grant;
    return made;
  }

  /** Gives the grant up, so everything goes on as it was. Not once it's committed. */
  cancel(id: string) {
    const grant = this.must(id);
    if (grant.state === "committed" || grant.state === "done")
      throw new LinkedError(`${grant.to} has them now: it can't be undone here`, 409);
    this.grants = this.grants.filter((g) => g !== grant);
    this.save();
    this.releases.get(id)?.();
    this.releases.delete(id);
  }

  private withdraw(link: string, ...states: string[]) {
    for (const g of this.grants.filter((g) => g.link === link && states.includes(g.state))) this.cancel(g.id);
  }

  /** Removes the old copies, once the other side says it has them. Their files are never touched. */
  remove(id: string) {
    const grant = this.must(id);
    if (grant.state !== "done") throw new LinkedError(`${grant.to} hasn't confirmed yet`, 409);
    const handed = handedWith(this.opts.stores, ids(grant));
    // The spaces last, as some stores drop what's of a space that's gone by themselves.
    for (const [, state] of statesOf(this.opts.stores).reverse()) state.drop(handed);
    this.grants = this.grants.filter((g) => g !== grant);
    this.save();
    this.releases.delete(id);
  }

  /** What the other end of the link asks. Only a link with a key of its own can. */
  async answer(linkId: string, { verb, id }: HandoverAsk): Promise<unknown> {
    if (!this.started) throw new LinkedError("starting up: try again in a moment", 503);
    this.expire();
    this.linked(linkId);
    const mine = this.grants.filter((g) => g.link === linkId);
    if (verb === "offer") return { grant: mine.find((g) => g.state === "offered" || g.state === "frozen")?.id };
    const grant = mine.find((g) => g.id === id);
    if (verb === "state") return { state: grant?.state ?? "gone" };
    if (!grant) throw new LinkedError("The offer was canceled or has expired", 403);
    if (verb === "check") {
      if (grant.state !== "offered" && grant.state !== "frozen")
        throw new LinkedError("The offer was already used", 409);
      return this.bundle(grant);
    }
    if (verb === "pull") return this.pull(grant);
    // Something there stops it: everything goes on here, and the offer stands.
    if (verb === "abort") {
      if (grant.state !== "offered" && grant.state !== "frozen")
        throw new LinkedError("The offer was already used", 409);
      this.thaw(grant);
      return { state: grant.state };
    }
    if (verb === "commit") this.commit(grant);
    else if (grant.state === "committed") {
      grant.state = "done";
      this.save();
    } else if (grant.state !== "done") throw new LinkedError("The offer was canceled", 409);
    return { state: grant.state };
  }

  private async pull(grant: Kept): Promise<Bundle> {
    if (grant.state !== "offered" && grant.state !== "frozen") throw new LinkedError("The offer was already used", 409);
    this.pulling.add(grant.id);
    try {
      const before = await this.blockers(grant);
      if (before.length) throw new LinkedError(before.join("; "), 409);
      // Canceled while that was looked at.
      if (!this.grants.includes(grant)) throw new LinkedError("The offer was canceled", 409);
      if (grant.state === "offered") {
        grant.state = "frozen";
        this.save();
        this.hold(grant);
      }
      try {
        for (const session of this.sessionsOf(grant))
          if (session.state !== "asleep" && session.state !== "dead") await this.opts.agents.sleepNow(session.id);
        // A turn may have begun before the hold was on.
        const after = await this.blockers(grant);
        if (after.length) throw new LinkedError(after.join("; "), 409);
      } catch (e) {
        this.thaw(grant);
        throw e;
      }
      return await this.bundle(grant);
    } finally {
      this.pulling.delete(grant.id);
    }
  }

  /** Lets go of what a pull held; one that's committed stays held. */
  private thaw(grant: Kept) {
    if (grant.state !== "frozen") return;
    grant.state = "offered";
    this.save();
    this.releases.get(grant.id)?.();
    this.releases.delete(grant.id);
  }

  private commit(grant: Kept) {
    if (grant.state === "committed" || grant.state === "done") return;
    if (grant.state !== "frozen") throw new LinkedError("The offer was canceled", 409);
    if (this.pulling.has(grant.id)) throw new LinkedError("still being sent: try again in a moment", 503);
    grant.state = "committed";
    // The one write that moves them: what follows is done again at a start if it's cut off.
    this.save();
    this.apply(grant);
  }

  /** What the old copy no longer has: its files, what it was to do, and who it's shown to. */
  private apply(grant: Kept) {
    const { stores, links } = this.opts;
    const spaces = ids(grant);
    const handed = handedWith(stores, spaces);
    stores.inbox.withdraw((e) => handed.sessions.has(e.to));
    stores.requests.handover().drop(handed);
    stores.subscriptions.handover().drop(handed);
    stores.tasks.switchOff(spaces);
    // The old copy asks the user for nothing, and has no news.
    stores.needsYou.handover().drop(handed);
    stores.updates.handover().drop(handed);
    for (const id of spaces) if (stores.spaces.has(id)) stores.spaces.markNeedsYou(id, false);
    stores.spaces.forgetFolders(spaces);
    links.forgetSpaces(spaces);
    grant.applied = true;
    this.save();
  }

  private bundle(grant: Kept): Promise<Bundle> {
    const { stores } = this.opts;
    const handed = handedWith(stores, ids(grant));
    const parts = Object.fromEntries(statesOf(stores).map(([name, state]) => [name, state.export(handed)]));
    const lower = grant.spaces.flatMap(({ id }) => {
      const level = this.opts.levelOf(hostOf(stores.spaces.get(id).settings));
      return level === "full" ? [] : [{ space: id, level }];
    });
    return this.blockers(grant).then((blockers) => {
      const machine = this.spacesOf(grant.pick, grant.id).machine;
      const bundle = {
        version: BUNDLE_VERSION,
        zone: timeZone(),
        ...(machine && this.opts.levelOf(machine) === "full" && { machine }),
        grant: grant.id,
        spaces: grant.spaces,
        parts,
        cuts: this.cuts(grant, handed.sessions),
        blockers,
        lower,
      };
      if (Buffer.byteLength(JSON.stringify(bundle)) > MOST_BUNDLE)
        throw new LinkedError("These spaces' chats are too large to hand over at once", 409);
      return bundle;
    });
  }

  /** What has an end on each side, which doesn't go on. */
  private cuts(grant: Kept, sessions: ReadonlySet<string>): string[] {
    const { stores, links } = this.opts;
    const spaces = ids(grant);
    const across = stores.subscriptions.handover();
    const all = across.export({
      spaces: new Set(stores.spaces.list().map((s) => s.id)),
      sessions: every(stores),
      logs: sessions,
    });
    const kept = new Set(across.export({ spaces, sessions, logs: sessions }).map((s) => s.id));
    const followed = all.filter(
      (s) => !kept.has(s.id) && (sessions.has(s.watcher) || (s.scope.kind === "space" && spaces.has(s.scope.spaceId))),
    );
    const outputs = stores.tasks
      .list()
      .flatMap((t) => (spaces.has(t.spaceId) && t.output && !spaces.has(t.output.spaceId) ? [t] : []));
    const workers = links
      .all()
      .flatMap((l) => [
        ...l.made.filter((m) => m.space && spaces.has(m.space)),
        ...l.workers.filter((w) => spaces.has(w.by) && !w.settled),
      ]);
    const count = (n: number, one: string, more: string) => (n ? [`${n} ${n === 1 ? one : more}`] : []);
    return [
      ...count(
        followed.length,
        "subscription to or from a space that stays is removed",
        "subscriptions to or from a space that stays are removed",
      ),
      ...outputs.map((t) => `Schedule ${t.name}: results no longer go to a space that stays`),
      ...count(workers.length, "worker over a link stops reporting", "workers over links stop reporting"),
    ];
  }

  private async blockers(grant: Kept): Promise<string[]> {
    const { stores } = this.opts;
    const spaces = ids(grant);
    const name = (id: string) => stores.spaces.get(id).name;
    const gone = grant.spaces.filter((s) => !stores.spaces.has(s.id));
    if (gone.length) return gone.map((s) => `${s.name} was deleted`);
    const now = stores.spaces.has(grant.pick.space) ? this.spacesOf(grant.pick, grant.id) : undefined;
    const granted = ids(grant);
    const changed =
      !now || now.spaces.length !== granted.size || now.spaces.some((s) => !granted.has(s.id))
        ? ["The spaces changed since the offer: offer them again"]
        : [];
    const moving = grant.spaces.flatMap((s) =>
      this.opts.moving?.(s.id) ? [`${s.name} is being moved to another machine`] : [],
    );
    // Waits for an agent that won't be there: a Codex conversation starts over on the other side.
    const unheard = stores.sessions
      .list()
      .flatMap((r) =>
        r.cli === "codex" && r.spaceId && granted.has(r.spaceId) && stores.inbox.next(r.id)
          ? [`${name(r.spaceId)}'s agent has messages waiting: let it read them first`]
          : [],
      );
    const busy = this.sessionsOf(grant).flatMap((s) =>
      s.state === "running" || s.waiting || s.ownTurn || s.background
        ? [`${name(s.spaceId as string)}'s agent is working or waiting for an answer`]
        : [],
    );
    const open = (await this.terminalsIn(grant.spaces)).map(
      ({ space }) =>
        `A terminal is open in ${name(space.id)}: close it in Admin › Links on the Meatspace offering the spaces`,
    );
    const commands = stores.tasks
      .commandsRunning()
      .flatMap((id) => (spaces.has(id) ? [`A scheduled command is running in ${name(id)}`] : []));
    const hosts = new Set(grant.spaces.map((s) => hostOf(stores.spaces.get(s.id).settings)));
    const off = [...hosts].flatMap((h) => (this.opts.connected(h) ? [] : [`${h} isn't connected`]));
    return [
      ...new Set([...changed, ...(now?.problems ?? []), ...moving, ...off, ...busy, ...unheard, ...open, ...commands]),
    ];
  }

  private sessionsOf(grant: Kept): AgentSession[] {
    const spaces = ids(grant);
    return this.opts.agents.list().filter((s) => s.spaceId !== undefined && spaces.has(s.spaceId));
  }

  private hold(grant: Kept) {
    if (this.releases.has(grant.id)) return;
    this.releases.set(grant.id, this.opts.agents.holdForMove([...ids(grant)], grant.to, "handed"));
  }

  private linked(id: string) {
    const link = this.opts.links.must(id);
    if (link.way.kind !== "dial" && link.way.kind !== "accept")
      throw new LinkedError("this needs a link with its own key, not the one that came with a machine", 409);
    if (!this.opts.links.live(link)) throw new LinkedError("this link is off", 403);
    return link;
  }

  private must(id: string): Kept {
    const grant = this.grants.find((g) => g.id === id);
    if (!grant) throw new LinkedError("no such hand-over", 404);
    return grant;
  }

  private expire() {
    for (const grant of [...this.grants])
      if ((grant.state === "offered" || grant.state === "frozen") && Date.parse(grant.expiresAt) <= this.time())
        this.cancel(grant.id);
  }

  private time = () => (this.opts.now ?? Date.now)();

  private save() {
    writeJsonFile(this.file, this.grants);
  }
}

const ids = (grant: Pick<HandoverGrant, "spaces">) => new Set(grant.spaces.map((s) => s.id));
const every = (stores: Stores) => new Set(stores.sessions.list().map((r) => r.id));
