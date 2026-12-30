import { SendLinked, ShareSpaces, SpaceId } from "@meatspace/shared";
import { Hono } from "hono";
import { ZodError } from "zod";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
import { LinkedError, type Others } from "./others";

/** The linked Meatspaces, under /api/linked: the user's alone, as agents reach them by message_agent. */
export const linkedRoutes = (others: Others) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof LinkedError) return c.json({ error: e.message }, e.status);
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      throw e;
    })
    .use(usersOnly)
    .get("/", (c) => c.json(others.list()))
    .put("/:machine/shared", withBody(ShareSpaces), async (c) => {
      await others.share(c.req.param("machine"), c.var.body.spaces);
      return c.body(null, 204);
    })
    .get("/:machine/spaces/:id", async (c) =>
      c.json(await others.chat(c.req.param("machine"), SpaceId.parse(c.req.param("id")))),
    )
    .post("/:machine/spaces/:id/messages", withBody(SendLinked), async (c) => {
      const { machine, id } = c.req.param();
      return c.json(await others.send(machine, SpaceId.parse(id), c.var.body.text, { kind: "user" }), 202);
    })
    .delete("/:machine/messages/:id", (c) => {
      others.dismiss(c.req.param("machine"), c.req.param("id"));
      return c.body(null, 204);
    });
