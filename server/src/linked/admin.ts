import { rmSync } from "node:fs";
import { join } from "node:path";
import type { LinkChange, LinkInfo, NewLink } from "@meatspace/shared";
import { HOST_KEY, LinkedError, type Links } from "./links";
import type { Others } from "./others";
import type { Peers } from "./peers";
import type { Served } from "./served";
import { authorizedKeysLine, linkKey } from "./ssh";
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
};

/** Where each link keeps its files. */
export const linkFolder = (dataDir: string) => (link: string) => join(dataDir, "links", link);

/** What the user does with links, and what's shown of them. Only theirs: agents are refused these routes. */
export class LinkAdmin {
  constructor(private readonly opts: LinkAdminOptions) {
    const { links, folder } = opts;
    links.on("removed", (link) => rmSync(folder(link.id), { recursive: true, force: true }));
    // Ssh is asked again what it knows the host by.
    links.on("approved", (link) => {
      if (link.changed === HOST_KEY) rmSync(join(folder(link.id), "known_hosts"), { force: true });
    });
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
    const error =
      changed === HOST_KEY
        ? "its host key has changed"
        : changed !== undefined
          ? "another Meatspace is there than before"
          : reachable || off
            ? undefined
            : peers.error(id);
    return {
      id,
      name,
      kind: way.kind,
      on: !off,
      reachable,
      joined: link.peer !== undefined,
      ...(error && { error }),
      changed: changed !== undefined,
      ...(way.kind === "dial" && { key: way.key, command: way.command }),
      ...(way.kind === "accept" && {
        line: authorizedKeysLine(serveCommand(id), way.key),
        command: serveCommand(id),
      }),
      gives,
      ...others.view(link),
    };
  }

  async add(link: NewLink): Promise<LinkInfo> {
    const { links, folder, serveCommand } = this.opts;
    const id = newLinkId();
    if (link.kind === "accept") {
      // Two links with one key couldn't be told apart.
      const key = link.key.split(" ").slice(0, 2).join(" ");
      if (links.all().some((l) => l.way.kind === "accept" && l.way.key.split(" ").slice(0, 2).join(" ") === key))
        throw new LinkedError("there's a link with that key already", 409);
      // Said now rather than when the line is asked for.
      authorizedKeysLine(serveCommand(id), link.key);
      return this.shown(links.add({ id, name: link.name, way: { kind: "accept", key: link.key } }));
    }
    try {
      const key = await linkKey(folder(id));
      return this.shown(links.add({ id, name: link.name, way: { kind: "dial", command: link.command, key } }));
    } catch (e) {
      rmSync(folder(id), { recursive: true, force: true });
      throw e;
    }
  }

  async change(id: string, change: LinkChange) {
    const { links, others } = this.opts;
    links.change(id, change);
    // What's collected from is told by being asked, so it knows before this returns.
    if (change.gives && links.get(id)?.way.kind === "client") await others.fresh(id);
  }

  approve(id: string) {
    this.opts.links.approve(id);
  }

  /** One made by adding a machine lasts as long as the machine does: it can only be turned off. */
  remove(id: string) {
    const { way } = this.opts.links.must(id);
    if (way.kind === "client" || way.kind === "asked")
      throw new LinkedError("this link comes with a machine: turn it off instead");
    this.opts.links.remove(id);
  }
}
