import { HandoverGrantRequest, HandoverPick, HandoverTake } from "@meatspace/shared";
import { Hono } from "hono";
import { ZodError } from "zod";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
import { LinkedError } from "../linked/links";
import { SpaceNotFoundError } from "../spaces/store";
import type { Giving } from "./giving";
import type { HandoverTaker } from "./taking";

/** Handing spaces over, under /api/handover: the user's alone, on both sides. */
export const handoverRoutes = ({ giving, taker }: { giving: Giving; taker: HandoverTaker }) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof LinkedError) return c.json({ error: e.message }, e.status);
      if (e instanceof SpaceNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      throw e;
    })
    .use(usersOnly)
    .get("/", async (c) => c.json({ grants: await giving.listed(), taking: taker.status() }))
    .post("/pick", withBody(HandoverPick), async (c) => c.json(await giving.pick(c.var.body)))
    .post("/grants", withBody(HandoverGrantRequest), async (c) => c.json(await giving.grant(c.var.body), 201))
    .delete("/grants/:id", (c) => {
      giving.cancel(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/grants/:id/close-terminals", async (c) => {
      await giving.closeTerminals(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/grants/:id/remove", (c) => {
      giving.remove(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/taking/give-up", async (c) => {
      await taker.giveUpNow();
      return c.body(null, 204);
    })
    .get("/links/:link/offered", async (c) => c.json(await taker.offered(c.req.param("link"))))
    .get("/links/:link", async (c) => c.json(await taker.preflight(c.req.param("link"))))
    .post("/take", withBody(HandoverTake), async (c) => c.json((await taker.take(c.var.body)) ?? null));
