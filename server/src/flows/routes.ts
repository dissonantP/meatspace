import { CreateFlowRequest, FlowDefinition, FlowId, type FlowPrompt, RenameFlowRequest } from "@meatspace/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { idParam, ifMatch, withBody, withEtag } from "../http";
import type { RoleStore } from "../roles/store";
import { flowPrompt } from "./prompt";
import { FlowExistsError, FlowNotFoundError, type FlowStore, StaleFlowError } from "./store";

const MAX_BYTES = 1024 * 1024;

/** The user's workflows under /api/flows. Each response with one flow has its version as ETag. */
export const flowRoutes = (flows: FlowStore, roles: RoleStore) =>
  new Hono()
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
    .use(bodyLimit({ maxSize: MAX_BYTES, onError: (c) => c.json({ error: "the workflow is too big" }, 413) }))
    .get("/", (c) => c.json(flows.list()))
    .post("/", withBody(CreateFlowRequest), (c) =>
      withEtag(c, flows.create(c.var.body.name, c.var.body.from, { byAgent: !!c.get("agentSession") }), 201),
    )
    .get("/:id", (c) => withEtag(c, flows.get(idParam(c, FlowId, "workflow"))))
    .get("/:id/prompt", (c) => {
      const { id, definition } = flows.get(idParam(c, FlowId, "workflow"));
      return c.json({ id, name: definition.name, prompt: flowPrompt(definition, roles) } satisfies FlowPrompt);
    })
    .put("/:id", withBody(FlowDefinition), (c) =>
      withEtag(
        c,
        flows.update(idParam(c, FlowId, "workflow"), ifMatch(c, "workflow"), c.var.body, {
          byAgent: !!c.get("agentSession"),
        }),
      ),
    )
    .patch("/:id", withBody(RenameFlowRequest), (c) =>
      withEtag(
        c,
        flows.rename(idParam(c, FlowId, "workflow"), ifMatch(c, "workflow"), c.var.body.name, {
          byAgent: !!c.get("agentSession"),
        }),
      ),
    )
    .delete("/:id", (c) => {
      flows.delete(idParam(c, FlowId, "workflow"), ifMatch(c, "workflow"));
      return c.body(null, 204);
    });
