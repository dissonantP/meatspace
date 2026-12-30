import { DismissRequest } from "@meatspace/shared";
import { Hono } from "hono";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
import type { Overview } from "./overview";

/** /api/overview: what needs the user. Theirs alone: it says what each machine would take. */
export const overviewRoutes = (overview: Overview) =>
  new Hono()
    .use(usersOnly)
    .get("/", async (c) => c.json(await overview.list()))
    .post("/dismiss", withBody(DismissRequest), async (c) => {
      const { id } = c.var.body;
      if (!(await overview.dismiss(id))) return c.json({ error: `there's nothing to leave as it is at ${id}` }, 404);
      return c.body(null, 204);
    });
