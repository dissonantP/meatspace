import { EventEmitter } from "node:events";
import { realpathSync } from "node:fs";
import { relative, sep } from "node:path";
import {
  LINK_LEVEL,
  type LinkBehind,
  type LinkChange,
  type LinkGives,
  type LinkHappened,
  type MachineLevel,
  opensSpaces,
} from "@meatspace/shared";
import type { LinkOrigin } from "../agents/off-machine";
import { linkOrigin } from "../agents/off-machine";
import { behind } from "./level";
import { type LinkRecord, LinkStore, NOTHING, newRecord, nothingYet } from "./store";

/** A public key without its comment. */
export const keyBody = (key: string) => key.split(" ").slice(0, 2).join(" ");

export class LinkedError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 412 | 413 | 429 | 503 = 400,
  ) {
    super(message);
  }
}

const RANK: MachineLevel[] = ["isolated", "replies-only", "chat-only", "full"];
/** What an agent that may do less than one on its own machine counts for at most. */
const atMostChatOnly = (level: MachineLevel) => (RANK.indexOf(level) > 2 ? "chat-only" : level);

/** In `changed`, in place of another Meatspace's id. */
export const HOST_KEY = "host-key";

/** Whether a space it showed it doesn't any more. */
function hides(was: LinkGives, now: LinkGives): boolean {
  if (now.spaces === "all") return false;
  return was.spaces === "all" || was.spaces.some((id) => !(now.spaces as string[]).includes(id));
}

/** The link with that id, if it lets the user at its other end operate the space just now. */
export function operates(
  links: Pick<Links, "get" | "live" | "shows">,
  full: (link: string) => boolean,
  id: string,
  space: string,
): LinkRecord | undefined {
  const link = links.get(id);
  return link && links.live(link) && full(id) && links.shows(link, space) ? link : undefined;
}

/** Why the link waits for the user's approval, if it does. */
export function unapproved({ changed }: LinkRecord): string | undefined {
  if (changed === undefined) return undefined;
  return changed === HOST_KEY ? "its host key has changed" : "another Meatspace is there than before";
}

/**
 * The links between this Meatspace and others, and what the user lets each have: rights hang on the link, never on an id
 * or an origin the other side states. Emits `change` with a link's id when what it is or gives has changed.
 */
export class Links extends EventEmitter<{
  change: [id: string];
  removed: [link: LinkRecord];
  approved: [link: LinkRecord];
  replaced: [link: LinkRecord];
  behind: [link: LinkRecord, side: LinkBehind];
}> {
  private readonly store: LinkStore;
  private readonly keeping: ((id: string) => string | undefined)[] = [];

  /** `why` says why a link can't be removed just now, if it can't. */
  keepWhile(why: (id: string) => string | undefined) {
    this.keeping.push(why);
  }

  constructor(dataDir: string) {
    super();
    this.store = new LinkStore(dataDir);
  }

  get requests() {
    return this.store.value.requests;
  }

  set requests(requests) {
    this.store.value.requests = requests;
    this.store.save();
  }

  /** The link that accepts `key`, whatever comment it has. */
  accepting(key: string): LinkRecord | undefined {
    return this.all().find((l) => l.way.kind === "accept" && keyBody(l.way.key) === keyBody(key));
  }

  get self(): string {
    return this.store.value.self;
  }

  get repliedAt(): Record<string, string> {
    return this.store.value.repliedAt;
  }

  /** A space here had an event that alerts, which the links that show it pass on. */
  happened(space: string, ...events: (keyof LinkHappened)[]) {
    const at = new Date().toISOString();
    const now = Object.fromEntries(events.map((event) => [event, at]));
    this.store.value.happened[space] = { ...this.happenedIn(space), ...now };
    this.store.save();
  }

  happenedIn(space: string): LinkHappened {
    return this.store.value.happened[space] ?? {};
  }

  all(): LinkRecord[] {
    return this.store.value.links;
  }

  get(id: string): LinkRecord | undefined {
    return this.all().find((l) => l.id === id);
  }

  must(id: string): LinkRecord {
    const link = this.get(id);
    if (!link) throw new LinkedError("there's no such link", 404);
    return link;
  }

  ofMachine(machine: string): LinkRecord | undefined {
    return this.all().find((l) => l.way.kind === "client" && l.way.machine === machine);
  }

  asked(): LinkRecord | undefined {
    return this.all().find((l) => l.way.kind === "asked");
  }

  /** Whether it gives and takes anything just now. */
  live(link: LinkRecord): boolean {
    return !link.off && link.changed === undefined;
  }

  save() {
    this.store.save();
  }

  add(of: Pick<LinkRecord, "name" | "way"> & Partial<LinkRecord>): LinkRecord {
    this.freeName(of.name);
    const link = newRecord(of);
    this.all().push(link);
    this.changed(link.id);
    return link;
  }

  private freeName(name: string, but?: string) {
    if (this.all().some((l) => l.id !== but && l.name === name))
      throw new LinkedError(`there's a link called ${name} already`, 409);
  }

  change(id: string, { name, on, notify, gives, sitesAddress }: LinkChange) {
    const link = this.must(id);
    if (name !== undefined) this.freeName(name, id);
    if (gives && hides(link.gives, gives)) this.endSites(id);
    Object.assign(link, {
      ...(sitesAddress !== undefined && { sitesAddress: sitesAddress || undefined }),
      ...(name !== undefined && { name }),
      ...(on !== undefined && { off: !on }),
      // Turned off, what happens meanwhile isn't alerted later.
      ...(on === false && { heard: undefined }),
      ...(notify !== undefined && { notify }),
      ...(gives && { gives }),
    });
    this.changed(id);
  }

  /** Addresses of Sites given to the other end so far stop working for good (see sites.ts). */
  endSites(id: string) {
    this.must(id).sitesEpoch += 1;
    this.store.save();
  }

  /** The host of a link dialled over SSH shows another key than the one kept: nothing goes until the user approves. */
  hostChanged(id: string) {
    const link = this.must(id);
    if (link.changed !== undefined) return;
    link.changed = HOST_KEY;
    this.changed(id);
  }

  /**
   * The user takes what has turned up at the other end as the one linked. Another Meatspace starts with nothing; after
   * another host key, ssh is asked again what it knows that host by.
   */
  approve(id: string) {
    const link = this.must(id);
    if (link.changed === undefined) return;
    this.emit("approved", link);
    if (link.changed === HOST_KEY) {
      link.changed = undefined;
      return this.changed(id);
    }
    Object.assign(link, {
      peer: link.changed,
      changed: undefined,
      gives: NOTHING,
      ...nothingYet(),
    });
    this.changed(id);
  }

  remove(id: string) {
    const link = this.must(id);
    for (const keeps of this.keeping) {
      const why = keeps(id);
      if (why) throw new LinkedError(why, 409);
    }
    this.store.value.links = this.all().filter((l) => l.id !== id);
    this.store.save();
    this.emit("removed", link);
    this.emit("change", id);
  }

  /**
   * Another Meatspace than before is at the other end, on a link nothing has to be approved for: nothing of the one
   * before is its, and with `gives`, it isn't given what that one was.
   */
  replaced(id: string, peer: string, gives?: LinkGives) {
    const link = this.must(id);
    Object.assign(link, { ...(gives && { gives }), ...nothingYet(), peer });
    link.sitesEpoch += 1;
    this.emit("replaced", link);
    this.changed(id);
  }

  /** Keeps which Meatspace is at the other end; false if it's another than before, which the user then has to approve. */
  pin(id: string, peer: string): boolean {
    const link = this.must(id);
    if (peer === this.self) return false;
    if (link.peer === undefined) {
      link.peer = peer;
      this.store.save();
    } else if (link.peer !== peer) {
      if (link.changed !== peer) {
        link.changed = peer;
        this.changed(id);
      }
      return false;
    }
    return true;
  }

  /**
   * Keeps the other side's level, and emits `behind` when a side is first found behind the other. Again only once this
   * one has changed its level, whatever the other says meanwhile. No `change`, which would ask it again at once.
   */
  heardLevel(id: string, level: number) {
    const link = this.must(id);
    const side = behind(level);
    const news = side && link.told?.[side] !== LINK_LEVEL ? side : undefined;
    if (link.level === level && !news) return;
    link.level = level;
    if (news) link.told = { ...link.told, [news]: LINK_LEVEL };
    this.store.save();
    if (news) this.emit("behind", link, news);
  }

  /** What a link is has been changed in place. */
  touch(id: string) {
    this.changed(id);
  }

  private changed(id: string) {
    this.store.save();
    this.emit("change", id);
  }

  /** Whether the space shows at the other end. */
  /**
   * Also a space its agents had made under one it's shown, while it's shown that one, and while a folder it borrowed is
   * still of one it's shown.
   */
  shows(link: LinkRecord, space: string): boolean {
    const { gives, made } = link;
    if (gives.spaces === "all" || (gives.spaces as string[]).includes(space)) return true;
    return made.some(
      (m) =>
        m.space === space &&
        m.under !== space &&
        this.shows(link, m.under) &&
        (m.within === undefined || this.within(link, m.within)),
    );
  }

  /** A space's folder on this machine; set by what has the spaces (see LinkedWorkers). */
  folderOf: (space: string) => string | undefined = () => undefined;

  spaceIds: () => string[] = () => [];

  /** The folders the link is shown in their own right: not by way of one a worker of its borrowed. */
  folders(link: LinkRecord): string[] {
    const { gives, made } = link;
    const own = made.flatMap((m) => (m.space && m.within === undefined && this.shows(link, m.space) ? [m.space] : []));
    const picked = gives.spaces === "all" ? this.spaceIds() : (gives.spaces as string[]);
    return [...picked, ...own].flatMap((id) => this.folderOf(id) ?? []);
  }

  /** Whether the folder `real` (its real path) is in one of those. */
  within(link: LinkRecord, real: string): boolean {
    return this.folders(link).some((folder) => {
      try {
        const to = relative(realpathSync(folder), real);
        return to !== ".." && !to.startsWith(`..${sep}`) && !to.startsWith(sep);
      } catch {
        return false;
      }
    });
  }

  /** Whether the other end may start messaging the space. */
  opens(link: LinkRecord, space: string): boolean {
    return opensSpaces(link.gives.level) && this.shows(link, space);
  }

  /** The link an origin names, if it's still there. */
  of(origin: LinkOrigin): LinkRecord | undefined {
    if ("machine" in origin) return this.ofMachine(origin.machine);
    return "link" in origin ? this.get(origin.link) : this.asked();
  }

  /**
   * How far the words with the origin of a link count. None for a link that gives and takes nothing just now.
   */
  level(origin: LinkOrigin): MachineLevel {
    const link = this.of(origin);
    // A machine's words with no link kept of it are as before there were any: chat only, at most.
    if (!link) return "machine" in origin ? "chat-only" : "isolated";
    if (!this.live(link)) return "isolated";
    return "kind" in origin && origin.kind === "limited" ? atMostChatOnly(link.gives.level) : link.gives.level;
  }

  /** How an agent is told whose words these are. */
  named(origin: LinkOrigin): string {
    const link = this.of(origin);
    if ("machine" in origin || link?.way.kind === "client") {
      const machine = link?.way.kind === "client" ? link.way.machine : "machine" in origin ? origin.machine : "";
      return `the Meatspace on the machine "${machine}"`;
    }
    if (!link || link.way.kind === "asked") return "the Meatspace linked to this one";
    return `the Meatspace "${link.name}"`;
  }

  /** The origin under which what comes over the link is kept. */
  originOf(id: string, kind?: "user" | "limited"): string {
    return linkOrigin(id, kind);
  }

  /** Takes spaces that were handed over out of what every link is given and keeps of workers. */
  forgetSpaces(ids: ReadonlySet<string>) {
    for (const link of this.all()) {
      const { spaces } = link.gives;
      if (spaces !== "all") link.gives = { ...link.gives, spaces: spaces.filter((id) => !ids.has(id)) };
      link.made = link.made.filter((m) => !(m.space && ids.has(m.space)));
      link.workers = link.workers.filter((w) => !ids.has(w.by));
    }
    this.save();
  }

  /** Also shows these spaces over the link. Its level, which is for all it shows, stays as it is. */
  show(id: string, spaces: string[]) {
    const { gives } = this.must(id);
    if (gives.spaces === "all") return;
    const shown = [...new Set([...gives.spaces, ...spaces])] as typeof gives.spaces;
    this.change(id, { gives: { ...gives, spaces: shown } });
  }
}
