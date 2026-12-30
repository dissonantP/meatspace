import { type AgentSession, LINK_LIMITS } from "@meatspace/shared";
import { hostOf, linkedOrigin, RateLimit } from "../agents/off-machine";
import { ChainError } from "../chain/chain";
import type { InboxStore } from "../chain/inbox";
import { LEVEL_NAMES, type MachineLevels } from "../machines/levels";
import type { Others } from "./others";
import type { Served } from "./served";

/**
 * The addresses message_agent takes besides space ids: a space of a linked Meatspace, a space the Meatspace linked to
 * this one has shared, and an answer to a message from there.
 */
export const LINK_ADDRESS =
  /^(?:linked:[a-z0-9-]+:[A-Za-z0-9_-]{1,64}|contact:[A-Za-z0-9_-]{1,64}|reply:[A-Za-z0-9-]{1,64})$/;

export type LinkingOptions = {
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

  /** For list_spaces: the spaces of other Meatspaces that `caller` can message, apart from this one's own. */
  list(caller: AgentSession) {
    const level = this.opts.levels.of(caller);
    // One that may only answer has been told whom to answer.
    if (level !== "full" && level !== "chat-only") return {};
    // A space's name and description are its Meatspace's words, so an isolated machine's aren't passed on.
    const spaces = this.opts.others.spaces().filter(({ machine }) => this.opts.levels.heardFrom(linkedOrigin(machine)));
    const linked = spaces.map(({ machine, space }) => ({
      spaceId: `linked:${machine}:${space.id}`,
      name: space.name,
      meatspaceOn: machine,
      ...(space.description && { description: space.description }),
      state: space.state,
    }));
    const contacts = this.opts.served.contacts().map(({ id, name, description }) => ({
      spaceId: `contact:${id}`,
      name,
      ...(description && { description }),
    }));
    return { ...(linked.length && { linked }), ...(contacts.length && { contacts }) };
  }

  async send(caller: AgentSession, address: string, text: string, call?: string) {
    const { levels, others, served } = this.opts;
    if (!caller.spaceId) throw new ChainError("you aren't a space's agent");
    const [kind, first = "", second = ""] = address.split(":");
    const level = levels.of(caller);
    const whose = `the user's setting for ${levels.whose(caller)} is "${LEVEL_NAMES[level]}"`;
    if (level === "isolated") throw new ChainError(`${whose}: you can't send other agents anything`);
    if (level === "replies-only" && !this.messaged(caller, address))
      throw new ChainError(`${whose}: you can only answer agents that messaged you`);
    if (level !== "full" && !this.limit.allow(hostOf(caller)))
      throw new ChainError("too much from this machine just now: wait a few minutes");
    if (text.length > LINK_LIMITS.text)
      throw new ChainError(`too long for another Meatspace: ${LINK_LIMITS.text} characters at most`);
    if (kind !== "linked") {
      const to = kind === "contact" ? { contact: first } : { reply: first };
      const entryId = served.queue(caller.spaceId, to, text, call);
      const note = served.collecting()
        ? "It waits until the other Meatspace collects it."
        : "The other Meatspace hasn't asked lately: it may be off, or not linked any more. It waits until it's collected.";
      return { entryId, note };
    }
    const by = { kind: "agent" as const, space: caller.spaceId, limited: level !== "full" };
    const sent = await others.send(first, second, text, by, call);
    if (sent.state === "failed") throw new ChainError(sent.error ?? "the other Meatspace refused it");
    return {
      entryId: sent.id,
      ...(sent.state === "waiting" && { note: "Its Meatspace can't be reached now: it goes once it can." }),
    };
  }

  /** Whether a message answered by `address` has reached `caller`. */
  private messaged(caller: AgentSession, address: string): boolean {
    return this.opts.inbox.of(caller.id).some((e) => e.kind === "linked" && e.replyTo === address && e.deliveredAt);
  }
}
