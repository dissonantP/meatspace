import {
  LINK_API_BODY,
  LINK_PATH,
  LinkApiCall,
  LinkItemAsk,
  LinkMessage,
  LinkRemoveAsk,
  LinkStartAsk,
  LinkSync,
  SpaceId,
  ZodError,
} from "@meatspace/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ChainError } from "../chain/chain";
import { HandoverAsk } from "../handover/bundle";
import { withBody } from "../http";
import { SpaceAgentError } from "../spaces/agent";
import { SpaceNotFoundError } from "../spaces/store";
import { LinkedError } from "./links";
import type { Served } from "./served";

/** All the other end of a link may ask, over the link `linkOf` names. */
export const linkRoutes = (served: Served, linkOf: () => string) =>
  new Hono()
    .basePath(LINK_PATH)
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request" }, 400);
      if (e instanceof LinkedError) return c.json({ error: e.message }, e.status);
      if (e instanceof SpaceNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof SpaceAgentError || e instanceof ChainError) return c.json({ error: e.message }, 400);
      console.error("the linked Meatspace asked:", e);
      return c.json({ error: "it failed" }, 500);
    })
    // A call of the API carries what that route takes, an attached file among it.
    .use((c, next) =>
      bodyLimit({ maxSize: c.req.path === `${LINK_PATH}/api` ? LINK_API_BODY : 2 * 1024 * 1024 })(c, next),
    )
    .post("/api", withBody(LinkApiCall), (c) => served.operate(linkOf(), c.var.body, c.req.raw.signal))
    .post("/sync", withBody(LinkSync), (c) => c.json(served.sync(linkOf(), c.var.body)))
    .post("/handover", withBody(HandoverAsk), async (c) => c.json(await served.handover(linkOf(), c.var.body)))
    .post("/workers", withBody(LinkStartAsk), async (c) => c.json({ space: await served.start(linkOf(), c.var.body) }))
    .post("/workers/remove", withBody(LinkRemoveAsk), async (c) => {
      return c.json({ made: await served.removeSpace(linkOf(), c.var.body) });
    })
    .post("/messages", withBody(LinkMessage), async (c) => c.json({ state: await served.take(linkOf(), c.var.body) }))
    .get("/spaces/:id/chat", (c) => c.json(served.chat(linkOf(), SpaceId.parse(c.req.param("id")))))
    .get("/share", (c) => c.json(served.offer(linkOf())))
    .post("/share/item", withBody(LinkItemAsk), (c) => c.json(served.item(linkOf(), c.var.body.id)))
    .post("/share/login", async (c) => c.json(await served.login(linkOf())));
