import { LinkChange, NewLink, SendLinked, SpaceId } from "@meatspace/shared";
import { Hono } from "hono";
import { ZodError } from "zod";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
import type { LinkAdmin } from "./admin";
import { LinkedError } from "./links";
import { operateRoutes } from "./operate";
import type { Others } from "./others";

/** The links, under /api/linked: the user's alone, as agents reach the other ends by message_agent. */
export const linkedRoutes = (admin: LinkAdmin, others: Others) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof LinkedError) return c.json({ error: e.message }, e.status);
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      throw e;
    })
    .use(usersOnly)
    // Another Meatspace's user operating this one reaches nothing of its links, nor through them a third.
    .route("/", operateRoutes(others))
    .get("/", (c) => c.json(admin.list()))
    .get("/requests", (c) => c.json(admin.requests()))
    .post("/requests/:id/approve", (c) => c.json(admin.approveRequest(c.req.param("id")), 201))
    .delete("/requests/:id", (c) => {
      admin.rejectRequest(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/:id/by-hand", (c) => {
      admin.byHand(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/:id/ask", async (c) => {
      await admin.askAgain(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/", withBody(NewLink), async (c) => c.json(await admin.add(c.var.body), 201))
    .patch("/:id", withBody(LinkChange), async (c) => {
      await admin.change(c.req.param("id"), c.var.body);
      return c.body(null, 204);
    })
    .post("/:id/approve", (c) => {
      admin.approve(c.req.param("id"));
      return c.body(null, 204);
    })
    .delete("/:id", (c) => {
      admin.remove(c.req.param("id"));
      return c.body(null, 204);
    })
    .get("/:id/spaces/:space", async (c) =>
      c.json(await others.chat(c.req.param("id"), SpaceId.parse(c.req.param("space")))),
    )
    .post("/:id/spaces/:space/messages", withBody(SendLinked), async (c) => {
      const { id, space } = c.req.param();
      const to = { space: SpaceId.parse(space) };
      return c.json(await others.send(id, to, c.var.body.text, { kind: "user" }), 202);
    })
    .delete("/:id/messages/:message", (c) => {
      others.dismiss(c.req.param("id"), c.req.param("message"));
      return c.body(null, 204);
    });
