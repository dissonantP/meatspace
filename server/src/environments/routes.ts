import { EnvironmentKind, KindName, NewEnvironmentRequest } from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { ConflictError, NotFoundError } from "../agents/manager";
import { usersOnly } from "../auth/middleware";
import { withBody, withQuery } from "../http";
import { errorResponses } from "../spaces/routes";
import type { Environments } from "./admin";

/**
 * Ephemeral environments under /api/environments: the kinds, the environments, and making and deleting one. Their
 * commands run on this machine and they cost money, so all of it is the user's alone.
 */
export const environmentRoutes = (environments: Environments) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof NotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof ConflictError) return c.json({ error: e.message }, 409);
      return errorResponses(e, c);
    })
    .use(usersOnly)
    .get("/", (c) => c.json(environments.list()))
    .post("/", withBody(NewEnvironmentRequest), async (c) => c.json(await environments.create(c.var.body), 201))
    .put("/kinds/:kind", withBody(EnvironmentKind), (c) => {
      const onlyNew = c.req.header("if-none-match") === "*";
      environments.saveKind(KindName.parse(c.req.param("kind")), c.var.body, { onlyNew });
      return c.body(null, 204);
    })
    .delete("/kinds/:kind", (c) => {
      environments.removeKind(c.req.param("kind"));
      return c.body(null, 204);
    })
    .post("/:name/retry", (c) => {
      environments.retry(c.req.param("name"));
      return c.body(null, 202);
    })
    .get("/:name/losses", async (c) => c.json(await environments.losses(c.req.param("name"))))
    // `?forget=true` removes what's recorded without running anything.
    .delete("/:name", withQuery(z.object({ forget: z.string().optional() })), async (c) => {
      await environments.remove(c.req.param("name"), { forget: c.var.query.forget === "true" });
      return c.body(null, 202);
    });
