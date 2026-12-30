import type { Flow, FlowSummary } from "@meatspace/shared";
import { hostIn, isRemote, originOf, spaceIsRemote } from "../agents/off-machine";
import type { MachineLevels } from "../machines/levels";
import { type FlowStore, FlowUnreviewedError } from "./store";

/** Where a workflow would be read: whether that's another machine, and whether words from `from` may go there. */
export type Reader = { remote: boolean; near: (from: string) => boolean };

/** Meatspace's own machine. */
export const HERE: Reader = { remote: false, near: () => false };

type Placed = { host?: string | undefined; spaceId?: string | undefined } | undefined;

/** Whether `from`'s words are as good to whoever is `at` as their own machine's (MachineLevels.sameSide). */
const nearAll = (levels: MachineLevels, at: Placed[], from: string) =>
  at.every((x) => levels.sameSide(originOf(x), from));

export const sessionReader = (levels: MachineLevels, session: Placed): Reader => ({
  remote: isRemote(session),
  near: (from) => isRemote(session) && nearAll(levels, [session], from),
});

/** A run in a space: where the space is set to, and where its agent is, if that differs. */
export const spaceReader = (
  levels: MachineLevels,
  spaces: { has(id: string): boolean; get(id: string): { settings: { host?: string | undefined } } },
  agents: { ofSpace(id: string): { host?: string | undefined } | undefined },
  spaceId: string,
): Reader => {
  if (!spaces.has(spaceId)) return HERE;
  const agent = agents.ofSpace(spaceId);
  const at = [spaces.get(spaceId).settings, ...(agent ? [agent] : [])].map(({ host }) => ({ host, spaceId }));
  return {
    remote: spaceIsRemote(spaces, agents, spaceId),
    near: (from) => at.every(isRemote) && nearAll(levels, at, from),
  };
};

/** Why `reader` isn't given the workflow, if it isn't. */
export function withheld({ definition }: Flow, { remote, near }: Reader): string | undefined {
  const { name, byAgent, fromHost } = definition;
  if (fromHost) {
    if (near(fromHost)) return undefined;
    return `the workflow ${name} was last saved from the machine "${hostIn(fromHost)}": the user has to open it and save it before it's used here`;
  }
  return remote && byAgent
    ? `an agent last changed the workflow ${name}: open it and save it to run it on another machine`
    : undefined;
}

/**
 * The user's workflows as one session may be given them. Whatever hands a session a workflow's text or
 * description takes this rather than the store, so the rule holds by every way there: agents here can't have
 * another machine follow what they wrote, and what an agent on a machine without full access wrote is only there
 * for that machine. On another machine none has a description, as an agent's can outlast the user's save,
 * which the editor makes without one.
 */
export class SessionFlows {
  constructor(
    private readonly flows: FlowStore,
    private readonly reader: Reader,
  ) {}

  list(): FlowSummary[] {
    return this.flows.list().flatMap(({ description, ...flow }) => {
      if (withheld(this.flows.get(flow.id), this.reader)) return [];
      return [{ ...flow, ...(!this.reader.remote && description ? { description } : {}) }];
    });
  }

  /** FlowUnreviewedError if it's not to be given there until the user saves it. */
  get(id: string): Flow {
    return this.shown(this.flows.get(id));
  }

  /** As FlowStore.find. */
  find(idOrName: string): Flow {
    return this.shown(this.flows.find(idOrName));
  }

  private shown(flow: Flow): Flow {
    const why = withheld(flow, this.reader);
    if (why) throw new FlowUnreviewedError(why);
    if (!this.reader.remote) return flow;
    return { ...flow, definition: { ...flow.definition, description: undefined } };
  }
}
