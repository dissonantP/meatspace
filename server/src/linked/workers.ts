import { realpathSync } from "node:fs";
import {
  type AgentsAcross,
  LINK_LIMITS,
  type LinkMade,
  type LinkStart,
  peerLine,
  type RequestStatus,
  type SpaceFolderChoice,
} from "@meatspace/shared";
import { looseness } from "../agents/cli/loosest";
import { isRemote, RateLimit } from "../agents/off-machine";
import type { InboxStore } from "../chain/inbox";
import type { MachineLevels } from "../machines/levels";
import type { Tracker } from "../requests/tracker";
import type { RoleStore } from "../roles/store";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceFolders } from "../spaces/folders";
import type { SpaceStore } from "../spaces/store";
import { LinkedError, type Links } from "./links";
import type { Asked, LinkRecord, Made } from "./store";

/** The inbox entry a message from over a link is kept as. */
export const linkedEntry = (link: string, id: string) => `linked.${link}.${id}`;

/** How long a role or folder name in an error may be: the other side cuts it too. */
const short = (text: string) => text.slice(0, LINK_LIMITS.description);

export type LinkedWorkersOptions = {
  links: Links;
  spaces: SpaceStore;
  folders: Pick<SpaceFolders, "create">;
  /** A folder's real place, if agents on this machine may work there; throws otherwise (see AgentManager). */
  resolveFolder: (path: string) => string;
  spaceAgents: SpaceAgents;
  inbox: InboxStore;
  roles: RoleStore;
  tracker: Tracker;
  levels: MachineLevels;
  /** The user's setting for agents making agents elsewhere (see spaces/across-machines.ts). */
  setting: () => AgentsAcross;
  /** Why the space can't be deleted now: an open terminal in it or below. */
  notRemove: (id: string) => Promise<string | undefined>;
  /** Deletes the space with what's under it, as the user's delete does, its files kept. */
  remove: (id: string) => Promise<unknown>;
  /** Reads how tasks stand, for one report; undefined for one that's gone or was closed with its space. */
  standings: () => (request: string) => RequestStatus | undefined;
};

export type Ended = NonNullable<LinkMade["ended"]>;

const ENDED: Record<Ended, string> = {
  crashed: "its agent crashed",
  failed: "its turn failed",
  unreported: "it ended without reporting",
};

/**
 * Where a message from there that answers `replyTo` goes and what task it's about, however it got here; `arrived` once
 * it's in that agent's inbox.
 */
export function answerTo(
  link: LinkRecord,
  replyTo: string | undefined,
  tracker: Pick<Tracker, "requests"> | undefined,
) {
  // A worker's word is about the task it was handed a part of, and finds its asker however long it takes.
  const asked = link.workers.find((w) => w.order === replyTo);
  return {
    asker: link.askers.find(([sent]) => sent === replyTo)?.[1] ?? asked?.by,
    about: asked?.part === undefined ? undefined : tracker?.requests.find((r) => r.id === asked.part)?.parent,
    arrived: () => {
      if (asked) asked.settled = true;
    },
  };
}

/** What another Meatspace said of why, as its words: cleaned, on one line, capped and quoted. */
export const theirReason = (reason: string) => JSON.stringify(peerLine(LINK_LIMITS.description).parse(reason));

/** Cuts `records` to what's kept, the oldest of those `over` first: one that isn't is never dropped. */
export function pruned<T>(records: T[], over: (record: T) => boolean): T[] {
  let excess = records.length - LINK_LIMITS.spaces;
  return excess <= 0 ? records : records.filter((r) => !(over(r) && excess-- > 0));
}

export type Order = { id: string; from: { name: string }; brief: string; start: LinkStart };

/**
 * Workers across links, both ways. For the other side it starts one in this one's tree, and deletes only what it had
 * started: everything about that is decided here, from what the link gives and the user's settings. For this side's
 * agents it keeps what was asked of the other, and takes what that one says came of it, about those asks only.
 */
export class LinkedWorkers {
  private readonly making = new Map<string, Promise<string>>();
  private readonly limit = new RateLimit(20);

  constructor(private readonly opts: LinkedWorkersOptions) {
    // What a borrowed folder has to still be in is read where the spaces are (see Links.shows).
    opts.links.folderOf = (id) => {
      const settings = opts.spaces.has(id) ? opts.spaces.get(id).settings : undefined;
      return settings && !isRemote(settings) ? settings.folder?.path : undefined;
    };
    opts.links.spaceIds = () => opts.spaces.list().map((s) => s.id);
  }

  /** Whether the other end's agents may have workers started here now. */
  takes(link: LinkRecord): boolean {
    const { links, levels, setting } = this.opts;
    return (
      links.get(link.id) === link &&
      links.live(link) &&
      link.gives.workers &&
      levels.ofOrigin(links.originOf(link.id)) === "full" &&
      setting() !== "off"
    );
  }

  private mustTake(link: LinkRecord) {
    if (!this.takes(link))
      throw new LinkedError(
        "the user there doesn't let this Meatspace's agents start workers: it takes Full access on the link, the link's switch for it, and \"Agents on the main machine can create agents on other machines and linked Meatspaces\"",
        403,
      );
  }

  /** Starts the worker asked for by `order`, once however often it's asked; the id of its space. */
  make(link: LinkRecord, order: Order): Promise<string> {
    const key = linkedEntry(link.id, order.id);
    let making = this.making.get(key);
    if (!making) {
      making = this.build(link, order).finally(() => this.making.delete(key));
      this.making.set(key, making);
    }
    return making;
  }

  private async build(link: LinkRecord, { id, from, brief, start }: Order): Promise<string> {
    const { spaces, inbox, roles } = this.opts;
    const before = link.made.find((m) => m.order === id);
    // Briefed already: it was made, whatever became of it since.
    if (before?.space && inbox.get(linkedEntry(link.id, id))) return before.space;
    if (before?.error) throw new LinkedError(before.error, 409);
    this.mustTake(link);
    if (link.made.filter((m) => this.alive(m)).length >= LINK_LIMITS.spaces)
      throw new LinkedError("too many workers of yours are there already: delete some first", 409);
    // One cut off before its brief: it goes on from the space it made.
    if (before?.space && spaces.has(before.space)) return this.brief(link, before, from.name, brief, start, false);
    if (!this.limit.allow(link.id)) throw new LinkedError("too many workers at once: try a little later", 429);
    const under = this.under(link, start.under);
    const folder = this.folder(link, under, start.folder);
    if (start.role !== undefined) {
      try {
        roles.load(start.role);
      } catch (e) {
        throw new LinkedError(short((e as Error).message), 400);
      }
    }
    const { loosestMode } = link.gives;
    const mode =
      loosestMode === "bypassPermissions" || looseness(start.mode) <= looseness(loosestMode) ? start.mode : loosestMode;
    const asked = spaces.withDefaults({
      parentId: under,
      name: start.name,
      settings: {
        folder,
        permissionMode: mode,
        ...(start.role !== undefined && { role: start.role }),
        ...(start.cli !== undefined && { agentCli: start.cli }),
      },
    });
    // A name taken, a folder that's no repo: said to them, not tried again.
    const space = await this.opts.folders.create(asked).catch((e) => {
      throw new LinkedError(short(`it couldn't be made: ${(e as Error).message}`), 400);
    });
    const borrowed =
      folder.kind === "existing" ? folder.path : folder.kind === "new-worktree" ? folder.repo : undefined;
    const made: Made = { order: id, under, space: space.id, ...(borrowed && { within: borrowed }) };
    this.keep(link, made);
    return this.brief(link, made, from.name, brief, start, true);
  }

  private alive({ space }: Made): boolean {
    return space !== undefined && this.opts.spaces.has(space);
  }

  /** Keeps what came of an ask, dropping old refused and deleted ones alone. */
  private keep(link: LinkRecord, made: Made) {
    link.made = pruned([...link.made.filter((m) => m.order !== made.order), made], (m) => !this.alive(m));
    this.opts.links.save();
  }

  /** The space it goes under: one the link is shown. */
  private under(link: LinkRecord, id: string): string {
    const { links, spaces } = this.opts;
    if (!spaces.has(id) || !links.shows(link, id)) throw new LinkedError("that space isn't open to you", 403);
    return id;
  }

  /**
   * A new folder, or one inside a folder of a space the link is shown: a worker shows with its files, so another
   * folder would show the other side more than the user gave it. On a machine of this Meatspace's, only a new one:
   * what a path there leads to isn't known here.
   */
  private folder(link: LinkRecord, under: string, asked: SpaceFolderChoice = { kind: "auto" }): SpaceFolderChoice {
    if (asked.kind === "auto" || asked.kind === "new-repo") return asked;
    const { links, spaces, resolveFolder } = this.opts;
    if (isRemote(spaces.get(under).settings))
      throw new LinkedError(
        "that space is on another machine there, where a worker's folder over a link is a new one",
        403,
      );
    let real: string | undefined;
    try {
      real = realpathSync(resolveFolder(asked.kind === "existing" ? asked.path : asked.repo));
    } catch {
      // Said as any other that isn't inside, so it tells nothing of what's there.
    }
    if (real === undefined || !links.within(link, real)) {
      const shown = links.folders(link);
      throw new LinkedError(
        short(
          `over a link a worker's folder is a new one, or in a folder of a space shared with you: ${shown.join(", ") || "none of them has one yet"}`,
        ),
        403,
      );
    }
    // Where it really is, so a link in the path that's changed later doesn't move it.
    return asked.kind === "existing" ? { ...asked, path: real } : { ...asked, repo: real };
  }

  /** Puts the worker on the task it was handed and gives it its brief, which starts its agent. */
  private async brief(
    link: LinkRecord,
    made: Made,
    from: string,
    text: string,
    { task }: LinkStart,
    /** The space was made just now: one from before may have been used since. */
    fresh: boolean,
  ): Promise<string> {
    const { links, spaces, spaceAgents, tracker } = this.opts;
    const space = made.space as string;
    const origin = links.originOf(link.id);
    // Nothing would ever hear of one that isn't briefed: it isn't left behind.
    const drop = async () => {
      if (!fresh) return;
      link.made = link.made.filter((m) => m !== made);
      links.save();
      if (spaces.has(space)) await this.opts.remove(space).catch((err) => console.error("removing a worker:", err));
    };
    // Its folder can take long to make, and the user may have said no since.
    if (!this.takes(link)) {
      await drop();
      this.mustTake(link);
    }
    if (task !== undefined && made.request === undefined) {
      made.request = tracker.add(space, task, { host: origin, link: link.id }).id;
      links.save();
    }
    const name = link.way.kind === "asked" ? "linked Meatspace" : link.name;
    try {
      await spaceAgents.post(space, {
        id: linkedEntry(link.id, made.order),
        from: null,
        kind: "linked",
        brief: true,
        text,
        sender: `${from} (${name})`,
        replyTo: `reply:${link.id}:${made.order}`,
        fromHost: origin,
        origin: { by: "agent", at: origin },
        ...(made.request !== undefined && { request: made.request }),
      });
    } catch (e) {
      await drop();
      throw new LinkedError(short(`its agent didn't start: ${(e as Error).message}`), 409);
    }
    return space;
  }

  /** Deletes a space made for this link, with what was made under it, and nothing else. */
  async remove(link: LinkRecord, id: string): Promise<LinkMade | undefined> {
    const { spaces } = this.opts;
    this.mustTake(link);
    const made = new Set(link.made.flatMap((m) => (m.space ? [m.space] : [])));
    if (!made.has(id))
      throw new LinkedError("your agents didn't make that space, so only the user there can delete it", 403);
    // Gone already: as asked.
    if (!spaces.has(id)) return this.said(link, id);
    // What a worker made below it is its own to have deleted with it.
    const theirs = (s: string): boolean => made.has(s) || theirsBy(spaces.get(s).createdBy);
    const theirsBy = (by: string | undefined): boolean => by !== undefined && spaces.has(by) && theirs(by);
    if (![...spaces.subtree(id)].every(theirs))
      throw new LinkedError(
        "the user there has put spaces under it that your agents didn't make: only they can delete it",
        403,
      );
    const no = await this.opts.notRemove(id);
    if (no) throw new LinkedError(no, 409);
    await this.opts.remove(id);
    return this.said(link, id);
  }

  /** What's to be heard of the space, as it's just been deleted: whether its task was done, above all. */
  private said(link: LinkRecord, space: string): LinkMade | undefined {
    const order = link.made.find((m) => m.space === space)?.order;
    return order === undefined ? undefined : this.report(link)[order];
  }

  /** Why one that was collected wasn't made or deleted, to be told the other side when it next asks. */
  refuse(link: LinkRecord, order: string, under: string, error: string) {
    const before = link.made.find((m) => m.order === order);
    this.keep(link, { ...before, order, under: before?.under ?? under, error: short(error) });
  }

  /** How what the other side asked for stands, for it to hear. */
  report(link: LinkRecord): Record<string, LinkMade> {
    const { spaces, inbox } = this.opts;
    const status = this.opts.standings();
    return Object.fromEntries(
      link.made.map((made) => {
        const { order, request, error, ended } = made;
        // Not to be heard of as there before it has its brief.
        const briefed = inbox.get(linkedEntry(link.id, order)) !== undefined;
        const space = briefed ? (made.space as LinkMade["space"]) : undefined;
        const gone = made.space !== undefined && !spaces.has(made.space);
        const now = request === undefined ? undefined : status(request);
        // A finished one stays finished, whether or not its space is still there.
        const part = request === undefined ? undefined : now === "done" || !gone ? (now ?? "gone") : "gone";
        return [
          order,
          {
            ...(space && { space }),
            ...(part && { status: part }),
            ...(error && { error }),
            ...(ended && { ended }),
            ...(gone && { gone }),
          },
        ];
      }),
    );
  }

  /** A worker's turn that was to report ended without: the side that asked is to hear it. */
  unanswered(space: string, how: Ended) {
    const boss = this.boss(space);
    const made = boss?.link.made.find((m) => m.order === boss.order);
    if (!made) return;
    made.ended = how;
    this.opts.links.save();
  }

  /** Whether the agent of the space `by` still waits for a worker's report from over a link. */
  awaits(by: string): boolean {
    const { links } = this.opts;
    return links.all().some((l) => links.live(l) && l.workers.some((w) => w.by === by && !w.settled && !w.gone));
  }

  /** The link and ask the worker of space `space` answers to, if another Meatspace had it made. */
  boss(space: string): { link: LinkRecord; order: string } | undefined {
    for (const link of this.opts.links.all()) {
      const made = link.made.find((m) => m.space === space);
      if (made) return { link, order: made.order };
    }
    return undefined;
  }

  // What this side asked of the other.

  /** Takes what the other side says of what was asked of it; anything it says of something else is skipped. */
  heard(link: LinkRecord, made: Record<string, LinkMade> | undefined) {
    for (const asked of [...link.workers]) {
      const said = made?.[asked.order];
      if (said) this.came(link, asked, said);
    }
  }

  /** What came of one worker asked for. */
  came(link: LinkRecord, asked: Asked, { space, status, error, ended, gone }: LinkMade) {
    const { links, tracker } = this.opts;
    if (error && !asked.space) return this.failed(link, asked, error);
    if (space && !asked.space) {
      asked.space = space;
      // To be messaged at once; the next sync says the same.
      if (!link.contacts.some((c) => c.id === space)) link.contacts.push({ id: space, name: asked.name });
      if (asked.tell) {
        asked.tell = undefined;
        this.tell(
          link,
          asked,
          "ready",
          `Your worker "${asked.name}" is ready: space linked:${link.id}:${space}. It has its brief.`,
        );
      }
      links.save();
    }
    if (status && asked.part) tracker.heardOfPart(asked.part, status);
    if (gone && !asked.gone) {
      asked.gone = true;
      links.save();
    }
    // One being deleted from here isn't waited for.
    const deleting = [...link.outbox, ...link.sent.filter((s) => s.state !== "failed" && s.state !== "delivered")];
    if (!(ended || gone) || asked.settled || deleting.some((d) => d.remove !== undefined && d.remove === asked.space))
      return;
    asked.settled = true;
    links.save();
    const why = ended ? ENDED[ended] : "it was deleted there";
    this.tell(
      link,
      asked,
      "ended",
      `No report is coming from your worker "${asked.name}" over the link "${link.name}": ${why}.`,
    );
  }

  /** It wasn't made: its part goes, and an agent that was told it was on its way is told. */
  failed(link: LinkRecord, asked: Asked, reason: string) {
    const { links, tracker } = this.opts;
    link.workers = link.workers.filter((w) => w !== asked);
    links.save();
    if (asked.part) tracker.heardOfPart(asked.part, "never");
    if (asked.tell)
      this.tell(
        link,
        asked,
        "failed",
        `Your worker "${asked.name}" didn't start over the link "${link.name}".`,
        reason,
      );
  }

  /** It wouldn't delete the worker: the agent that asked is told why. */
  kept(link: LinkRecord, by: string, order: string, space: string, reason: string) {
    const name = link.workers.find((w) => w.space === space)?.name ?? space;
    this.tell(
      link,
      { by, order },
      "kept",
      `Your worker "${name}" over the link "${link.name}" wasn't deleted.`,
      reason,
    );
  }

  /** Its space there is deleted. */
  removed(link: LinkRecord, space: string) {
    for (const asked of link.workers.filter((w) => w.space === space))
      if (asked.part) this.opts.tracker.heardOfPart(asked.part, "gone");
    link.workers = link.workers.filter((w) => w.space !== space);
    link.contacts = link.contacts.filter((c) => c.id !== space);
    this.opts.links.save();
  }

  /**
   * Meatspace's own word to the agent of the space that asked, in words of its own. What the other side gave as the
   * reason goes by itself, as what came over the link.
   */
  private tell(link: LinkRecord, asked: Pick<Asked, "by" | "order">, what: string, text: string, reason?: string) {
    const { links, spaces, spaceAgents, inbox } = this.opts;
    const id = `linked.worker.${what}.${asked.order}`;
    if (!spaces.has(asked.by) || !spaceAgents.of(asked.by) || inbox.get(id)) return;
    const post = (entry: Parameters<SpaceAgents["post"]>[1]) =>
      spaceAgents
        .post(asked.by, entry)
        .catch((e) => console.error(`telling ${asked.by} of its worker:`, (e as Error).message));
    void post({ id, from: null, kind: "linked", sender: "Meatspace", text });
    if (reason === undefined) return;
    const origin = links.originOf(link.id);
    void post({
      id: `${id}.reason`,
      from: null,
      kind: "linked",
      theirs: true,
      sender: link.name,
      text: theirReason(reason),
      fromHost: origin,
      origin: { by: "agent", at: origin },
    });
  }
}
