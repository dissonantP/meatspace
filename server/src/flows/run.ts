import { FlowId, SpaceId, type SpaceWorkflows, type Task } from "@meatspace/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AgentManager } from "../agents/manager";
import { callerMode } from "../agents/modes";
import { agentError } from "../agents/routes";
import { idParam } from "../http";
import type { RoleStore } from "../roles/store";
import { SpaceAgentError, type SpaceAgents } from "../spaces/agent";
import { SpaceNotFoundError, type SpaceStore } from "../spaces/store";
import { CLAUDE_SESSION, type FlowSession, flowPrompt } from "./prompt";
import { FlowNotFoundError, type FlowStore, FlowUnreviewedError } from "./store";

/** The CLI and mode a space's agent runs with, which its workflows' instructions are written for. */
export const spaceSession =
  (spaces: SpaceStore) =>
  (spaceId: string): FlowSession => {
    const settings = spaces.has(spaceId) ? spaces.get(spaceId).settings : undefined;
    return { cli: settings?.agentCli === "codex" ? "codex" : "claude", mode: settings?.permissionMode };
  };

/** A workflow as a run in a space takes it: its name, and its instructions as they read now. */
export type RunnableWorkflow = (id: string, spaceId: string) => { name: string; prompt: string };

/**
 * Reads a workflow for a run. FlowNotFoundError if it's deleted or its file no longer validates.
 * FlowUnreviewedError on another machine if an agent last changed it: agents here can't have
 * another machine follow what they wrote.
 */
export const runnableWorkflow =
  (
    flows: FlowStore,
    roles: RoleStore,
    remote: (spaceId: string) => boolean,
    sessionOf: (spaceId: string) => FlowSession = () => CLAUDE_SESSION,
  ): RunnableWorkflow =>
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
    return { name: definition.name, prompt: flowPrompt(shown, roles, sessionOf(spaceId)) };
  };

/** The workflows the space uses: the recorded ones and its schedules', leaving out any that are gone. */
function spaceWorkflows(flows: FlowStore, tasks: readonly Task[], spaceId: string): SpaceWorkflows {
  const scheduled = new Set(
    tasks.flatMap((t) => (t.spaceId === spaceId && t.action.kind === "workflow" ? [t.action.workflow] : [])),
  );
  const used = new Set([...flows.uses.of(spaceId), ...scheduled]);
  return flows.list().flatMap(({ id }) => (used.has(id) ? [{ id, scheduled: scheduled.has(id) }] : []));
}

const flowParam = (raw: string) => {
  const id = FlowId.safeParse(raw);
  if (!id.success) throw new HTTPException(400, { message: "invalid workflow id" });
  return id.data;
};

/**
 * A space's workflows under /api/spaces. GET /:id/workflows lists those it uses, DELETE
 * /:id/workflows/:workflow takes one off that list, and POST /:id/workflows/:workflow/run sends it
 * to the space's agent's inbox: run by the user it counts as their prompt; run by an agent it's
 * from that agent.
 */
export const spaceWorkflowRoutes = (
  workflow: RunnableWorkflow,
  spaceAgents: SpaceAgents,
  agents: AgentManager,
  { flows, spaces, tasks }: { flows: FlowStore; spaces: SpaceStore; tasks: () => readonly Task[] },
) =>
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
    .get("/:id/workflows", (c) => {
      const { id } = spaces.get(idParam(c, SpaceId, "space"));
      return c.json(spaceWorkflows(flows, tasks(), id));
    })
    .delete("/:id/workflows/:workflow", (c) => {
      const { id } = spaces.get(idParam(c, SpaceId, "space"));
      flows.uses.remove(id, flowParam(c.req.param("workflow")));
      return c.body(null, 204);
    })
    .post("/:id/workflows/:workflow/run", async (c) => {
      const spaceId = idParam(c, SpaceId, "space");
      const id = flowParam(c.req.param("workflow"));
      const { name, prompt } = workflow(id, spaceId);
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
      flows.uses.add(spaceId, id);
      return c.body(null, 202);
    });
