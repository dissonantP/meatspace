import { FlowId, SpaceId } from "@meatspace/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AgentManager } from "../agents/manager";
import { callerMode } from "../agents/modes";
import { agentError } from "../agents/routes";
import { idParam } from "../http";
import type { RoleStore } from "../roles/store";
import { SpaceAgentError, type SpaceAgents } from "../spaces/agent";
import { SpaceNotFoundError } from "../spaces/store";
import { flowPrompt } from "./prompt";
import { FlowNotFoundError, type FlowStore, FlowUnreviewedError } from "./store";

/** A workflow as a run in a space takes it: its name, and its instructions as they read now. */
export type RunnableWorkflow = (id: string, spaceId: string) => { name: string; prompt: string };

/**
 * Reads a workflow for a run. FlowNotFoundError if it's deleted or its file no longer validates.
 * FlowUnreviewedError on another machine if an agent last changed it: agents here can't have
 * another machine follow what they wrote.
 */
export const runnableWorkflow =
  (flows: FlowStore, roles: RoleStore, remote: (spaceId: string) => boolean): RunnableWorkflow =>
  (id, spaceId) => {
    let definition: ReturnType<FlowStore["get"]>["definition"];
    try {
      definition = flows.get(id).definition;
    } catch (e) {
      if (!(e instanceof FlowNotFoundError)) throw e;
      throw new FlowNotFoundError(`the workflow ${id} has been deleted or no longer validates`);
    }
    if (definition.byAgent && remote(spaceId))
      throw new FlowUnreviewedError(
        `an agent last changed the workflow ${definition.name}: open it and save it to run it on another machine`,
      );
    // Another machine gets no description: an agent's can outlast the user's save, which the editor makes without one.
    const shown = remote(spaceId) ? { ...definition, description: undefined } : definition;
    return { name: definition.name, prompt: flowPrompt(shown, roles) };
  };

/**
 * Run now under /api/spaces: POST /:id/workflows/:workflow/run sends the workflow to the space's
 * agent's inbox. Run by the user it counts as their prompt; run by an agent it's from that agent.
 */
export const workflowRunRoutes = (workflow: RunnableWorkflow, spaceAgents: SpaceAgents, agents: AgentManager) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof FlowNotFoundError || e instanceof SpaceNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof FlowUnreviewedError) return c.json({ error: e.message }, 409);
      if (e instanceof SpaceAgentError) return c.json({ error: e.message }, 400);
      if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
      const res = agentError(e, c);
      if (res) return res;
      throw e;
    })
    .post("/:id/workflows/:workflow/run", async (c) => {
      const spaceId = idParam(c, SpaceId, "space");
      const id = FlowId.safeParse(c.req.param("workflow"));
      if (!id.success) return c.json({ error: "invalid workflow id" }, 400);
      const { name, prompt } = workflow(id.data, spaceId);
      const from = c.get("agentSession") ?? null;
      // As for a prompt: how freely agents run is the user's call.
      if (from && !spaceAgents.mayStart(spaceId, callerMode(agents.get(from))))
        throw new HTTPException(403, {
          message: "only the user can start an agent in a different permission mode than yours",
        });
      await spaceAgents.post(spaceId, {
        from,
        kind: "workflow",
        taskName: `Workflow: ${name}`,
        ...(!from && { byUser: true }),
        text: prompt,
      });
      return c.body(null, 202);
    });
