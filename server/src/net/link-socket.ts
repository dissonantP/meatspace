import type { Server } from "node:http";
import { LINK_PATH, LinkMessage, LinkSync, SpaceId, ZodError } from "@meatspace/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ChainError } from "../chain/chain";
import { withBody } from "../http";
import type { Served } from "../linked/served";
import { SpaceAgentError } from "../spaces/agent";
import { SpaceNotFoundError } from "../spaces/store";
import { linkSocketPath } from "./link-socket-path";
import { listenOwnerSocket } from "./owner-socket";

export const linkRoutes = (served: Served) =>
  new Hono()
    .basePath(LINK_PATH)
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request" }, 400);
      if (e instanceof SpaceNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof SpaceAgentError || e instanceof ChainError) return c.json({ error: e.message }, 400);
      console.error("the linked Meatspace asked:", e);
      return c.json({ error: "it failed" }, 500);
    })
    .use(bodyLimit({ maxSize: 2 * 1024 * 1024 }))
    .post("/sync", withBody(LinkSync), (c) => c.json(served.sync(c.var.body)))
    .post("/messages", withBody(LinkMessage), async (c) => c.json({ state: await served.take(c.var.body) }))
    .get("/spaces/:id/chat", (c) => c.json(served.chat(SpaceId.parse(c.req.param("id")))));

/**
 * Serves what the linked Meatspace may ask, and nothing else, on a unix socket only the login user can open. Who can
 * open it can already read and write everything in the config folder.
 */
export const listenLinkSocket = (configDir: string, served: Served): Server =>
  listenOwnerSocket(linkSocketPath(configDir), linkRoutes(served).fetch);
