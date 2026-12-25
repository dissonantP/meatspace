import type { Flow, FlowSummary } from "@meatspace/shared";
import { type FlowStore, FlowUnreviewedError } from "./store";

/**
 * The user's workflows as one session may be given them. Whatever hands a session a workflow's text or
 * description takes this rather than the store, so the rule holds by every way there: agents here can't have
 * another machine follow what they wrote. On another machine one an agent last changed isn't there, and none
 * has a description, as an agent's can outlast the user's save, which the editor makes without one.
 */
export class SessionFlows {
  constructor(
    private readonly flows: FlowStore,
    private readonly remote: boolean,
  ) {}

  list(): FlowSummary[] {
    const all = this.flows.list();
    if (!this.remote) return all;
    return all.flatMap(({ description: _, ...flow }) => (this.flows.get(flow.id).definition.byAgent ? [] : [flow]));
  }

  /** FlowUnreviewedError on another machine if an agent last changed it. */
  get(id: string): Flow {
    return this.shown(this.flows.get(id));
  }

  /** As FlowStore.find. */
  find(idOrName: string): Flow {
    return this.shown(this.flows.find(idOrName));
  }

  private shown(flow: Flow): Flow {
    if (!this.remote) return flow;
    const { definition } = flow;
    if (definition.byAgent)
      throw new FlowUnreviewedError(
        `an agent last changed the workflow ${definition.name}: open it and save it to run it on another machine`,
      );
    return { ...flow, definition: { ...definition, description: undefined } };
  }
}
