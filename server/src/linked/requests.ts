import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { type LinkAsk, type LinkRequestInfo, PublicKey } from "@meatspace/shared";
import { plain } from "../machines/link";
import { addKeyLine } from "./authorized-keys";
import { type LinkRequested, type Requested, requestLine } from "./hello";
import { keyBody, LinkedError, type Links } from "./links";
import { askThere, authorizedKeysLine, canAsk } from "./ssh";
import { type LinkRecord, newLinkId } from "./store";

// A link approved on the other side instead of its key and line being carried by hand. The side that dials asks over
// the user's own ssh; the request gives nothing. The user there approves it, which makes their end and writes the line.
// Whatever runs as that account can send a request, so both sides show a code made from the key.

/** How long a request waits, and how many at once. */
const WAIT_MS = 3600_000;
const MOST = 5;
const POLL_MS = 10_000;
const RETRY_MS = 180_000;

export function linkCode(key: string): string {
  const hex = createHash("sha256").update(keyBody(key)).digest("hex").slice(0, 8).toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4)}`;
}

export type LinkRequestsOptions = {
  links: Links;
  /** Where each link keeps its files. */
  folder: (link: string) => string;
  serveCommand: (link: string) => string[];
  /** The home of the account, with its `.ssh`. */
  home: string;
  onHold?: boolean;
  ask?: typeof askThere;
  now?: () => number;
};

/** Both ends of asking for a link: sending a request and waiting on it, and taking those of others. */
export class LinkRequests {
  private readonly asking = new Set<string>();
  /** When a link whose check didn't get through is checked again: refused logins, repeated, get a machine banned. */
  private readonly later = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly opts: LinkRequestsOptions) {}

  private get now() {
    return this.opts.now?.() ?? Date.now();
  }

  start() {
    if (this.opts.onHold) return;
    this.timer = setInterval(() => void this.poll(), POLL_MS);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  private waiting() {
    return this.opts.links.requests.filter((r) => r.at > this.now - WAIT_MS);
  }

  list(): LinkRequestInfo[] {
    const all = this.opts.links.all();
    return this.waiting().map(({ id, name, key, peer }) => {
      const already = all.find((l) => l.peer === peer)?.name;
      return { id, name, code: linkCode(key), ...(already && { already }) };
    });
  }

  /** Another Meatspace's request, which came to the peer socket. */
  take(asked: LinkRequested): Requested["state"] {
    const { links } = this.opts;
    const { id: peer, name, check, withdraw } = asked;
    // As parsed: what it was sent with around it must not get into authorized_keys.
    const key = PublicKey.parse(asked.key);
    if (links.accepting(key)) return "linked";
    if (withdraw) {
      links.requests = this.waiting().filter((r) => keyBody(r.key) !== keyBody(key));
      return "gone";
    }
    if (check) return this.waiting().some((r) => keyBody(r.key) === keyBody(key)) ? "waiting" : "gone";
    const others = this.waiting().filter((r) => keyBody(r.key) !== keyBody(key) && r.peer !== peer);
    const request = { id: randomUUID(), peer, name: plain(name).trim().slice(0, 60) || "Meatspace", key, at: this.now };
    links.requests = [...others, request].slice(-MOST);
    return "waiting";
  }

  /** Makes this side's end, and writes the line that lets the key in. It gives nothing until the user says. */
  approve(id: string): string {
    const { links, serveCommand, home } = this.opts;
    const request = this.waiting().find((r) => r.id === id);
    if (!request) throw new LinkedError("that request is gone: ask again from the other side", 404);
    if (links.accepting(request.key)) throw new LinkedError("there's a link with that key already", 409);
    const link = newLinkId();
    const line = authorizedKeysLine(serveCommand(link), request.key);
    let name = request.name;
    for (let n = 2; links.all().some((l) => l.name === name); n++) name = `${request.name} ${n}`;
    try {
      addKeyLine(home, line);
    } catch (e) {
      throw new LinkedError((e as Error).message, 409);
    }
    links.add({ id: link, name, way: { kind: "accept", key: request.key, line } });
    this.reject(id);
    return link;
  }

  reject(id: string) {
    this.opts.links.requests = this.waiting().filter((r) => r.id !== id);
  }

  /** The user sets the link up by hand instead: it's dialled from now on. */
  byHand(id: string) {
    this.answered(id, undefined);
  }

  /** Asks the other side of a dialled link to approve it. */
  async ask(id: string): Promise<void> {
    await this.send(id, false);
  }

  /** Takes back what a link that's being removed still waits on, so it can't be approved there. */
  async withdraw({ id, way }: LinkRecord): Promise<void> {
    if (this.opts.onHold || way.kind !== "dial" || way.ask?.state !== "waiting") return;
    const line = requestLine({ id: this.opts.links.self, name: hostname(), key: way.key, check: true, withdraw: true });
    try {
      await (this.opts.ask ?? askThere)(way.command, this.opts.folder(id), line);
    } catch (e) {
      console.error(`a removed link's request stays there until it expires: ${(e as Error).message}`);
    }
  }

  private async poll() {
    for (const link of this.opts.links.all()) {
      if (link.way.kind !== "dial" || link.way.ask?.state !== "waiting" || link.off) continue;
      if ((this.later.get(link.id) ?? 0) <= this.now) await this.send(link.id, true);
    }
  }

  private async send(id: string, check: boolean) {
    const { links, folder } = this.opts;
    const way = links.must(id).way;
    if (way.kind !== "dial" || !canAsk(way.command)) return;
    if (this.asking.has(id)) return;
    this.asking.add(id);
    const at = check ? (way.ask?.at ?? this.now) : this.now;
    try {
      const line = requestLine({ id: links.self, name: hostname(), key: way.key, check });
      const state = await (this.opts.ask ?? askThere)(way.command, folder(id), line);
      this.later.delete(id);
      // By this side's own clock too: one that answers "waiting" for ever isn't asked for ever.
      const late = state === "waiting" && at < this.now - WAIT_MS;
      this.answered(id, state === "linked" ? undefined : { state: late ? "gone" : state, at });
    } catch (e) {
      // A check that doesn't get through is tried again; a first request that doesn't is said.
      if (!check) this.answered(id, { state: "failed", error: (e as Error).message, at });
      else if (at < this.now - WAIT_MS) this.answered(id, { state: "gone", at });
      else this.later.set(id, this.now + RETRY_MS);
    } finally {
      this.asking.delete(id);
    }
  }

  private answered(id: string, ask: (LinkAsk & { at: number }) | undefined) {
    const link = this.opts.links.get(id);
    if (link?.way.kind !== "dial" || JSON.stringify(link.way.ask) === JSON.stringify(ask)) return;
    const { ask: _, ...way } = link.way;
    link.way = { ...way, ...(ask && { ask }) };
    this.opts.links.touch(id);
  }
}
