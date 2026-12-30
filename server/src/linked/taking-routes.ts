import { ApproveTakenRequest, TakeAccountRequest, TakeItemRequest } from "@meatspace/shared";
import { Hono } from "hono";
import { ZodError, z } from "zod";
import { usersOnly } from "../auth/middleware";
import { withBody, withQuery } from "../http";
import { ChangedItemError } from "../instructions/sharing";
import { AnswerError, DisconnectedError } from "../machines/link";
import { LinkedError } from "./links";
import type { Taking } from "./taking";

/** What's taken from the linked Meatspaces, under /api/taking: the user's alone, as it becomes instructions here. */
export const takingRoutes = (taking: Taking) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof LinkedError) return c.json({ error: e.message }, e.status);
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      if (e instanceof ChangedItemError) return c.json({ error: e.message }, 409);
      if (e instanceof AnswerError || e instanceof DisconnectedError) return c.json({ error: e.message }, 409);
      throw e;
    })
    .use(usersOnly)
    .get("/", async (c) => c.json(await taking.info()))
    .get("/item", withQuery(z.object({ id: z.string() })), async (c) => c.json(await taking.content(c.var.query.id)))
    .post("/items", withBody(TakeItemRequest), async (c) => {
      await taking.take(c.var.body.link, ...c.var.body.ids);
      return c.body(null, 204);
    })
    .delete("/items", withQuery(z.object({ id: z.string() })), async (c) => {
      await taking.leave(c.var.query.id);
      return c.body(null, 204);
    })
    .post("/approve", withBody(ApproveTakenRequest), async (c) => {
      await taking.approve(c.var.body.id, c.var.body.hash);
      return c.body(null, 204);
    })
    .put("/account", withBody(TakeAccountRequest), async (c) => {
      await taking.useAccount(c.var.body.link);
      return c.body(null, 204);
    });
