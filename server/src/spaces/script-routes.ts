import { SpaceId } from "@meatspace/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { ZodError, z } from "zod";
import type { ScriptToken } from "../auth/script-token";
import { ChainError } from "../chain/chain";
import { lifecycle } from "../health/lifecycle";
import type { RestartWait } from "../health/restart-wait";
import { withBody } from "../http";
import type { SpaceAgents } from "./agent";
import { SpaceAgentError } from "./agent";
import { SpaceNotFoundError } from "./store";

/** A script's message: the space, the name the message is labeled with (one short line), and the text. */
export const ScriptMessage = z.object({
  spaceId: SpaceId,
  sender: z.string().regex(/^[\w .-]{1,40}$/, "sender is a short name: letters, digits, spaces, _ . -"),
  text: z.string().min(1),
});

/** A script waiting to restart the server: the space that asked for it, when it goes ahead whatever is still working (ms), and whether what runs the agents is left alone. */
const AskRestart = z.object({
  from: SpaceId.optional(),
  until: z.number(),
  keepsAgents: z.boolean().optional(),
  keepsElsewhere: z.boolean().optional(),
});

/**
 * What a script on the host can do, with the token in `<config>/script-token` as `Authorization: Bearer` and nothing
 * else: POST /api/script/inbox posts a message to a space's agent, labeled as from the script `sender`, starting its
 * agent in the space's own settings if it has none. POST /api/script/restarting tells every open app that the server is about
 * to restart. GET /api/script/health says which server this is. With `restartWait` (on the script socket only), POST /api/script/restart-wait asks whether the server
 * may restart now, holding back new work until it does or DELETE calls it off (see RestartWait; deploy.sh does all three). Goes before the session check, as it takes no session.
 */
export const scriptRoutes = (token: ScriptToken, spaceAgents: SpaceAgents, restartWait?: RestartWait) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      if (e instanceof SpaceNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof SpaceAgentError) return c.json({ error: e.message }, 400);
      // The space takes nothing now, as one that's handed over doesn't.
      if (e instanceof ChainError) return c.json({ error: e.message }, 409);
      throw e;
    })
    .use(
      "/script/*",
      createMiddleware(async (c, next) => {
        const bearer = c.req.header("authorization")?.match(/^Bearer (\S+)$/)?.[1];
        if (!bearer || !token.matches(bearer)) return c.json({ error: "not allowed" }, 401);
        await next();
      }),
    )
    .get("/script/health", (c) => c.json({ bootId: lifecycle.bootId, commit: lifecycle.commit }))
    .post("/script/restarting", (c) => {
      lifecycle.restarting = true;
      return c.body(null, 204);
    })
    .post("/script/restart-wait", withBody(AskRestart), (c) =>
      restartWait ? c.json(restartWait.ask(c.var.body)) : c.json({ error: "not found" }, 404),
    )
    .delete("/script/restart-wait", (c) => {
      restartWait?.end();
      return c.body(null, 204);
    })
    .post("/script/inbox", bodyLimit({ maxSize: 1024 * 1024 }), withBody(ScriptMessage), async (c) => {
      const { spaceId, sender, text } = c.var.body;
      return c.json({ entryId: (await spaceAgents.messageFromScript(spaceId, sender, text)).id }, 202);
    });
