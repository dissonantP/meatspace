import { AddRequest, ChangeRequest, PutAside, SpaceId } from "@meatspace/shared";
import { type ErrorHandler, Hono } from "hono";
import { z } from "zod";
import { usersOnly } from "../auth/middleware";
import { withBody, withQuery } from "../http";
import type { MachineLevels } from "../machines/levels";
import { errorResponses } from "../spaces/routes";
import { boardOf } from "./board";
import { asksNow, type StandingOptions } from "./standing";
import { toldBoard } from "./told";
import { RequestNotFoundError, RequestRefusedError } from "./tracker";

const errors: ErrorHandler = (e, c) => {
  if (e instanceof RequestNotFoundError) return c.json({ error: e.message }, 404);
  return e instanceof RequestRefusedError ? c.json({ error: e.message }, 409) : errorResponses(e, c);
};

/**
 * The tracker under /api/requests: the user's requests by how they stand (`?space=<id>` for one space's,
 * `?older=1` with every finished one). Changing anything here is the user's; an agent has the `tracker` tool.
 */
export const requestRoutes = (o: StandingOptions, levels: MachineLevels) =>
  new Hono()
    .onError(errors)
    .get("/", withQuery(z.object({ space: SpaceId.optional(), older: z.literal("1").optional() })), (c) => {
      const { space, older } = c.var.query;
      if (space) o.spaces.get(space);
      const board = boardOf(o, { ...(space && { space }), older: !!older });
      const agent = c.get("agentSession");
      return c.json(agent ? toldBoard(o, levels, o.agents.get(agent), board) : board);
    })
    .post("/", usersOnly, withBody(AddRequest), async (c) => {
      const { space, title } = c.var.body;
      return c.json({ id: o.tracker.addByUser(space, title, c.get("linkUser")).id }, 201);
    })
    .post("/aside", usersOnly, withBody(PutAside), async (c) => {
      const { asks, aside } = c.var.body;
      o.tracker.putAside(asks, aside, asksNow(o));
      return c.body(null, 204);
    })
    .patch("/:id", usersOnly, withBody(ChangeRequest), async (c) => {
      o.tracker.change(c.req.param("id"), c.var.body, c.get("linkUser"));
      return c.body(null, 204);
    })
    .delete("/:id", usersOnly, (c) => {
      o.tracker.remove(c.req.param("id"), undefined, c.get("linkUser"));
      return c.body(null, 204);
    });
