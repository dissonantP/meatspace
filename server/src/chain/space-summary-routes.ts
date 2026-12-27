import { MarkSummarySeenRequest, SpaceId } from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { idParam, withBody } from "../http";
import { SpaceNotFoundError } from "../spaces/store";
import { NotHeardError, type SpaceSummaries, SpaceSummaryError } from "./space-summaries";

/** A space's Summary at /api/spaces/:id/summary, and moving its bookmark to a read of it at /summary/seen. */
export const spaceSummaryRoutes = (summaries: SpaceSummaries) => {
  const space = (c: Context) => idParam(c, SpaceId, "space");
  return new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      if (e instanceof SpaceNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof SpaceSummaryError) return c.json({ error: e.message }, 400);
      if (e instanceof NotHeardError) return c.json({ error: e.message }, 403);
      if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
      throw e;
    })
    .get("/:id/summary", async (c) => {
      const how = { wait: c.req.query("wait") !== "false", forAgent: !!c.get("agentSession") };
      return c.json(await summaries.read(space(c), how));
    })
    .post("/:id/summary/seen", withBody(MarkSummarySeenRequest), async (c) => {
      summaries.markSeen(space(c), c.var.body.cursor);
      return c.body(null, 204);
    });
};
