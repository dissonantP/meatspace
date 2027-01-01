import { rmSync } from "node:fs";
import { join } from "node:path";
import type { LinkChange, LinkInfo, NewLink } from "@meatspace/shared";
import { removeKeyLine } from "./authorized-keys";
import { HOST_KEY, LinkedError, type Links, unapproved } from "./links";
import type { Others } from "./others";
import type { Peers } from "./peers";
import { type LinkRequests, linkCode } from "./requests";
import type { Served } from "./served";
import { authorizedKeysLine, canAsk, keyFile, linkKey } from "./ssh";
import { type LinkRecord, newLinkId } from "./store";

export type LinkAdminOptions = {
  links: Links;
  others: Others;
  served: Served;
  peers: Pick<Peers, "connected" | "error">;
  /** Where each link keeps its key and the host's. */
  folder: (link: string) => string;
  /** The command of Meatspace's own that serves the link to whoever its key lets in (see serve.ts). */
  serveCommand: (link: string) => string[];
  requests: LinkRequests;
  /** The home of the account, with its `.ssh`. */
  home: string;
  /** A space's name, while there is that space. */
  spaceName: (id: string) => string | undefined;
};

/** Where each link keeps its files. */
export const linkFolder = (dataDir: string) => (link: string) => join(dataDir, "links", link);

/** What the user does with links, and what's shown of them. Only theirs: agents are refused these routes. */
export class LinkAdmin {
  constructor(private readonly opts: LinkAdminOptions) {
    const { links, folder } = opts;
    links.on("removed", (link) => {
      // The key goes at once; asking there needs only the rest.
      rmSync(keyFile(folder(link.id)), { force: true });
      void opts.requests.withdraw(link).finally(() => rmSync(folder(link.id), { recursive: true, force: true }));
      if (link.way.kind === "accept" && link.way.line) this.takeOut(link.way.line);
    });
    // Ssh is asked again what it knows the host by.
    links.on("approved", (link) => {
      if (link.changed === HOST_KEY) rmSync(join(folder(link.id), "known_hosts"), { force: true });
    });
  }

  /** A line left behind lets its key reach nothing, as its link is gone. */
  private takeOut(line: string) {
    try {
      removeKeyLine(this.opts.home, line);
    } catch (e) {
      console.error(`authorized_keys keeps the line of a removed link: ${(e as Error).message}`);
    }
  }

  list(): LinkInfo[] {
    return this.opts.links
      .all()
      .map((link) => this.shown(link))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private shown(link: LinkRecord): LinkInfo {
    const { others, served, peers, serveCommand } = this.opts;
    const { id, name, way, off, gives, changed } = link;
    const dialled = way.kind === "dial" || way.kind === "accept";
    const reachable =
      way.kind === "asked"
        ? !off && served.collecting(id)
        : (!dialled || peers.connected(id)) && others.reachable(link);
    const error = unapproved(link) ?? (reachable || off ? undefined : peers.error(id));
    return {
      id,
      name,
      kind: way.kind,
      on: !off,
      reachable,
      joined: link.peer !== undefined,
      ...(link.peer && { peer: link.peer }),
      ...(error && { error }),
      changed: changed !== undefined,
      notify: link.notify,
      ...(link.sitesAddress && { sitesAddress: link.sitesAddress }),
      ...(link.saidAddress !== undefined && { saidAddress: link.saidAddress }),
      ...(way.kind === "dial" && { key: way.key, command: way.command, canAsk: canAsk(way.command) }),
      ...(way.kind === "dial" &&
        way.ask &&
        link.peer === undefined && {
          ask: { state: way.ask.state, error: way.ask.error, code: linkCode(way.key) },
        }),
      ...(way.kind === "accept" && way.line && { wroteLine: true }),
      ...(way.kind === "accept" && {
        line: way.line ?? authorizedKeysLine(serveCommand(id), way.key),
        command: serveCommand(id),
      }),
      gives,
      made: link.made.flatMap(({ space }) => (space && this.opts.spaceName(space)) || []),
      ...others.view(link),
    };
  }

  async add(link: NewLink): Promise<LinkInfo> {
    const { links, folder, serveCommand } = this.opts;
    const id = newLinkId();
    if (link.kind === "accept") {
      // Two links with one key couldn't be told apart.
      if (links.accepting(link.key)) throw new LinkedError("there's a link with that key already", 409);
      // Said now rather than when the line is asked for.
      authorizedKeysLine(serveCommand(id), link.key);
      return this.shown(links.add({ id, name: link.name, way: { kind: "accept", key: link.key } }));
    }
    try {
      const key = await linkKey(folder(id));
      // Waiting from the start where it's asked there, so the link isn't dialled before that.
      const ask = canAsk(link.command) ? { ask: { state: "waiting" as const, at: Date.now() } } : {};
      links.add({ id, name: link.name, way: { kind: "dial", command: link.command, key, ...ask } });
    } catch (e) {
      rmSync(folder(id), { recursive: true, force: true });
      throw e;
    }
    await this.opts.requests.ask(id);
    return this.shown(links.must(id));
  }

  async change(id: string, change: LinkChange) {
    const { links, others } = this.opts;
    const link = links.must(id);
    // What happened while it couldn't be asked is from before they were on: it isn't alerted when it's back.
    if (change.notify && !link.notify && !others.reachable(link)) link.heard = undefined;
    links.change(id, change);
    // What's collected from is told by being asked, so it knows before this returns.
    if (change.gives && links.get(id)?.way.kind === "client") await others.fresh(id);
  }

  approve(id: string) {
    this.opts.links.approve(id);
  }

  requests() {
    return this.opts.requests.list();
  }

  byHand(id: string) {
    this.opts.requests.byHand(id);
  }

  askAgain(id: string) {
    return this.opts.requests.ask(id);
  }

  /** The new link, for the user to say what it gives. */
  approveRequest(id: string): LinkInfo {
    return this.shown(this.opts.links.must(this.opts.requests.approve(id)));
  }

  rejectRequest(id: string) {
    this.opts.requests.reject(id);
  }

  /** One made by adding a machine lasts as long as the machine does: it can only be turned off. */
  remove(id: string) {
    const { way } = this.opts.links.must(id);
    if (way.kind === "client" || way.kind === "asked")
      throw new LinkedError("this link comes with a machine: turn it off instead");
    this.opts.links.remove(id);
  }
}
