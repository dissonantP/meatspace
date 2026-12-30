import { UpdateSettings } from "@meatspace/shared";
import { Hono } from "hono";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
import { UpdateRefused, type Updates } from "./updates";

/** /api/updates: Meatspace updating itself. The user's only, as it fetches and runs code. */
export const updateRoutes = (updates: Updates) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof UpdateRefused) return c.json({ error: e.message }, 409);
      throw e;
    })
    .use(usersOnly)
    .get("/", async (c) => c.json(await updates.info({ blockers: true })))
    .put("/settings", withBody(UpdateSettings), (c) => {
      updates.setCheck(c.var.body.check);
      return c.body(null, 204);
    })
    .post("/check", async (c) => {
      await updates.check();
      return c.json(await updates.info({ blockers: true }));
    })
    .get("/preview", async (c) => c.json({ interrupted: await updates.interrupted() }))
    .post("/start", async (c) => {
      await updates.start();
      return c.body(null, 202);
    });
