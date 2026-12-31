import { type AgentSession, LINK_LIMITS } from "@meatspace/shared";
import { hostOf, RateLimit } from "../agents/off-machine";
import { ChainError } from "../chain/chain";
import type { InboxStore } from "../chain/inbox";
import { LEVEL_NAMES, type MachineLevels } from "../machines/levels";
import type { Links } from "./links";
import type { Others, Target } from "./others";
import type { Served } from "./served";
import type { LinkRecord } from "./store";

/**
 * The addresses message_agent takes besides space ids: a space of a linked Meatspace (`linked:<link>:<space>`) and an
 * answer to a message from there (`reply:<link>:<message>`). Before links had ids an agent may have been told
 * `linked:<machine>:<space>`, `contact:<space>` or `reply:<message>`.
 */
export const LINK_ADDRESS =
  /^(?:linked:[a-z0-9-]+:[A-Za-z0-9_-]{1,64}|contact:[A-Za-z0-9_-]{1,64}|reply:(?:[a-z0-9]+:)?[A-Za-z0-9-]{1,64})$/;

export type LinkingOptions = {
  links: Links;
  others: Others;
  served: Served;
  inbox: InboxStore;
  levels: MachineLevels;
};

/** What agents are given of the links between Meatspaces: who else there is to message, and messaging them. */
export class Linking {
  /** What each other host's agents have sent: whoever controls it controls all of them. */
  private readonly limit = new RateLimit();

  constructor(private readonly opts: LinkingOptions) {}

  /** Whether some linked Meatspace's user can open the space's Site over the link. */
  opensSite(space: string): boolean {
    const { links, levels } = this.opts;
    return links
      .all()
      .some((l) => links.live(l) && links.shows(l, space) && levels.ofOrigin(links.originOf(l.id)) === "full");
  }

  /** For list_spaces: the spaces of other Meatspaces that `caller` can message, apart from this one's own. */
  list(caller: AgentSession) {
    const level = this.opts.levels.of(caller);
    // One that may only answer has been told whom to answer.
    if (level !== "full" && level !== "chat-only") return {};
    const { links, levels } = this.opts;
    const linked = links
      .all()
      .filter((l) => links.live(l) && levels.heardFrom(links.originOf(l.id)))
      // A space's name and description are its Meatspace's words.
      .flatMap((link) =>
        link.contacts.map(({ id, name, description }) => {
          const state = link.spaces.find((s) => s.id === id)?.state;
          return {
            spaceId: `linked:${link.id}:${id}`,
            name,
            meatspace: link.name,
            ...(description && { description }),
            ...(state && { state }),
          };
        }),
      );
    return linked.length ? { linked } : {};
  }

  /** Who `address` names to `caller`, for the user to read; undefined if it's none here, or no one's known by it. */
  nameOf(caller: AgentSession, address: string): string | undefined {
    if (!LINK_ADDRESS.test(address)) return undefined;
    if (address.startsWith("reply:")) return this.heard(caller, address)?.sender;
    const { link, to } = this.lookUp(address);
    if (!link || !("space" in to)) return undefined;
    const space = link.contacts.find((c) => c.id === to.space) ?? link.spaces.find((s) => s.id === to.space);
    // An agent there that wrote from a space not open to us is known by what it wrote as.
    return space ? `${space.name} on ${link.name}` : this.heard(caller, address)?.sender;
  }

  /** What an address names. */
  private resolve(address: string): { link: LinkRecord; to: Target } {
    const { link, to } = this.lookUp(address);
    if (!link) throw new ChainError(`no link for ${address}: list_spaces has those there are`);
    return { link, to };
  }

  private lookUp(address: string): { link: LinkRecord | undefined; to: Target } {
    const { links, inbox } = this.opts;
    const [kind, first = "", second] = address.split(":");
    const found = (link: LinkRecord | undefined, to: Target) => ({ link, to });
    if (kind === "linked") return found(links.get(first) ?? links.ofMachine(first), { space: second ?? "" });
    if (kind === "contact") return found(links.asked(), { space: first });
    if (second !== undefined) return found(links.get(first), { replyTo: second });
    return found(inbox.get(`linked.${first}`) ? links.asked() : undefined, { replyTo: first });
  }

  async send(caller: AgentSession, address: string, text: string, call?: string) {
    const { levels, others, served } = this.opts;
    if (!caller.spaceId) throw new ChainError("you aren't a space's agent");
    const level = levels.of(caller);
    const whose = `the user's setting for ${levels.whose(caller)} is "${LEVEL_NAMES[level]}"`;
    if (level === "isolated") throw new ChainError(`${whose}: you can't send other agents anything`);
    if (level === "replies-only" && !this.messaged(caller, address))
      throw new ChainError(`${whose}: you can only answer agents that messaged you`);
    if (level !== "full" && !this.limit.allow(hostOf(caller)))
      throw new ChainError("too much from this machine just now: wait a few minutes");
    if (text.length > LINK_LIMITS.text)
      throw new ChainError(`too long for another Meatspace: ${LINK_LIMITS.text} characters at most`);
    const { link, to } = this.resolve(address);
    if (link.way.kind === "asked") {
      const entryId = served.queue(caller.spaceId, link.id, to, text, call, level !== "full");
      const note = served.collecting(link.id)
        ? "It waits until the other Meatspace collects it."
        : "The other Meatspace hasn't asked lately: it may be off, or not linked any more. It waits until it's collected.";
      return { entryId, note };
    }
    // What a machine's Meatspace wrote was collected with no address of its own to answer, so the answer says which
    // message it's to. One from before reads the space alone.
    const answered = link.way.kind === "client" && "space" in to ? this.answered(caller, address) : undefined;
    if ("space" in to && !answered && !link.contacts.some((c) => c.id === to.space))
      throw new ChainError(`no space ${to.space} open to you there: list_spaces has those there are`);
    const by = { kind: "agent" as const, space: caller.spaceId, limited: level !== "full" };
    const sent = await others.send(link.id, answered ? { ...to, replyTo: answered } : to, text, by, call);
    if (sent.state === "failed") throw new ChainError(sent.error ?? "the other Meatspace refused it");
    return {
      entryId: sent.id,
      ...(sent.state === "waiting" && { note: "Its Meatspace can't be reached now: it goes once it can." }),
    };
  }

  /** Whether a message answered by `address` has reached `caller`. */
  private messaged(caller: AgentSession, address: string): boolean {
    return this.heard(caller, address) !== undefined;
  }

  /** The other side's id of the newest message answered by `address` that has reached `caller`. */
  private answered(caller: AgentSession, address: string): string | undefined {
    return this.heard(caller, address)?.id.split(".").at(-1);
  }

  private heard(caller: AgentSession, address: string) {
    return this.opts.inbox.of(caller.id).findLast((e) => e.kind === "linked" && e.replyTo === address && e.deliveredAt);
  }
}
