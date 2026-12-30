import {
  ChangeFlowRequest,
  ChangeFlowStepRequest,
  CreateFlowRequest,
  type Flow,
  type FlowChange,
  FlowDefinition,
  FlowId,
  type FlowPrompt,
} from "@meatspace/shared";
import { type Context, Hono, type Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { idParam, ifMatch, withBody, withEtag } from "../http";
import type { RoleStore } from "../roles/store";
import { flowPrompt } from "./prompt";
import { type Reader, withheld } from "./session";
import { FlowExistsError, FlowNotFoundError, type FlowStore, StaleFlowError } from "./store";

const MAX_BYTES = 1024 * 1024;

/** Goes ahead of whatever reads a workflow's body, an agent's permission check too: a body is read once. */
export const flowBodyLimit = bodyLimit({
  maxSize: MAX_BYTES,
  onError: (c) => c.json({ error: "the workflow is too big" }, 413),
});

/** The keys whose values differ. */
const differing = (before: object, after: object) => {
  const [a, b] = [before, after] as Record<string, unknown>[];
  return Object.keys({ ...a, ...b }).filter((key) => JSON.stringify(a?.[key]) !== JSON.stringify(b?.[key]));
};

/** The workflow's own fields that differ, apart from what saving sets by itself. */
const changedFields = (before: Flow, after: Flow) =>
  differing(before.definition, after.definition).filter((key) => !["updatedAt", "byAgent", "fromHost"].includes(key));

/** The fields of one step that differ, as `name` or `data.<field>`. */
const changedStepFields = (before: Flow, after: Flow, step: string) => {
  const [a, b] = [before, after].map((flow) => flow.definition.nodes.find((n) => n.id === step));
  const data = differing(a?.data ?? {}, b?.data ?? {}).map((key) => `data.${key}`);
  return a?.name === b?.name ? data : ["name", ...data];
};

/** The user's workflows under /api/flows. Each response with one flow has its version as ETag. */
export const flowRoutes = (
  flows: FlowStore,
  roles: RoleStore,
  spaces: {
    of: (session: string) => string | undefined;
    has: (id: string) => boolean;
    reader: (session: string) => Reader;
    /** The workflow ids schedules name. */
    scheduled: () => string[];
  },
) => {
  /** Who is saving: see Writer. */
  const writer = (c: Context) => {
    const agent = !!c.get("agentSession");
    const own = c.get("ownOnly");
    return { byAgent: agent, ...(own && { fromHost: `${own.host}/${own.spaceId}` }) };
  };
  /** Why an agent isn't given, and can't touch, a workflow from a machine its own isn't. The user is. */
  const elsewhere = (c: Context, id: string) => {
    const agent = c.get("agentSession");
    if (!agent || !flows.list().some((f) => f.id === id && f.fromHost)) return undefined;
    return withheld(flows.get(id), spaces.reader(agent));
  };
  const keptAway = async (c: Context, next: Next) => {
    const why = elsewhere(c, c.req.param("id") ?? "");
    if (why) throw new HTTPException(403, { message: why });
    await next();
  };
  return new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) {
        const issue = e.issues[0];
        return c.json({ error: [issue?.path.join("."), issue?.message].filter(Boolean).join(": ") }, 400);
      }
      if (e instanceof FlowNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof FlowExistsError) return c.json({ error: e.message }, 409);
      if (e instanceof StaleFlowError) return c.json({ error: e.message }, 412);
      if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
      throw e;
    })
    .get("/", (c) => {
      const own = c.get("ownOnly");
      return c.json(flows.list().filter((f) => (own ? own.mayUse?.(f.id) : !elsewhere(c, f.id))));
    })
    .post("/", withBody(CreateFlowRequest), (c) => {
      const agent = c.get("agentSession");
      const why = c.var.body.from && elsewhere(c, c.var.body.from);
      if (why) throw new HTTPException(403, { message: why });
      const flow = flows.create(c.var.body.name, c.var.body.from, writer(c), spaces.scheduled());
      const space = c.var.body.space ?? (agent ? spaces.of(agent) : undefined);
      if (space && spaces.has(space)) flows.uses.add(space, flow.id);
      return withEtag(c, flow, 201);
    })
    .use("/:id", keptAway)
    .use("/:id/*", keptAway)
    .get("/:id", (c) => withEtag(c, flows.get(idParam(c, FlowId, "workflow"))))
    .get("/:id/prompt", (c) => {
      const { id, definition } = flows.get(idParam(c, FlowId, "workflow"));
      return c.json({ id, name: definition.name, prompt: flowPrompt(definition, roles) } satisfies FlowPrompt);
    })
    .put("/:id", withBody(FlowDefinition), (c) =>
      withEtag(c, flows.update(idParam(c, FlowId, "workflow"), ifMatch(c, "workflow"), c.var.body, writer(c))),
    )
    .patch("/:id", withBody(ChangeFlowRequest), (c) => {
      const before = flows.get(idParam(c, FlowId, "workflow"));
      const after = flows.change(before.id, ifMatch(c, "workflow"), c.var.body, writer(c));
      const { id, version } = after;
      const reply: FlowChange = { id, version, changed: changedFields(before, after) };
      return withEtag(c, reply);
    })
    .patch("/:id/steps/:step", withBody(ChangeFlowStepRequest), (c) => {
      const before = flows.get(idParam(c, FlowId, "workflow"));
      const step = c.req.param("step");
      const after = flows.changeStep(before.id, ifMatch(c, "workflow"), step, c.var.body, writer(c));
      const { id, version } = after;
      const reply: FlowChange = { id, version, changed: changedStepFields(before, after, step) };
      return withEtag(c, reply);
    })
    .delete("/:id", (c) => {
      flows.delete(idParam(c, FlowId, "workflow"), ifMatch(c, "workflow"));
      return c.body(null, 204);
    });
};
