import { linkApiRoute } from "@meatspace/shared";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AgentTokens } from "../agent-api/tokens";
import { hasSession } from "./session";
import type { Auth } from "./store";

declare module "hono" {
  interface ContextVariableMap {
    /** The agent session a request came from, when it came with that session's token rather than the user's cookie. */
    agentSession: string;
  }
}

/** What a request made inside the server can say of itself; nothing that comes over the network can set it. */
declare module "hono" {
  interface ContextVariableMap {
    /** The link whose user it is, who this Meatspace's user lets operate it (see linked/operated.ts). */
    linkUser: string;
  }
}

/**
 * Rejects requests without a valid session: with 401, or what `refuse` answers. A session is the user's cookie, or,
 * given `agents`, an agent session's token as `Authorization: Bearer`. The secret is read per request, as a password
 * change replaces it.
 */
export const requireSession = (
  auth: Pick<Auth, "secret">,
  {
    refuse = (c) => c.json({ error: "not logged in" }, 401),
    agents,
  }: { refuse?: (c: Context) => Response; agents?: Pick<AgentTokens, "sessionOf"> } = {},
) =>
  createMiddleware(async (c, next) => {
    const link = (c.env as { linkUser?: string } | undefined)?.linkUser;
    if (link !== undefined) {
      // Again here, though only a listed route is ever asked: one pattern too wide mustn't be the whole account.
      if (!linkApiRoute(c.req.method, c.req.path.slice("/api/".length))) return refuse(c);
      c.set("linkUser", link);
      return next();
    }
    const bearer = c.req.header("authorization")?.match(/^Bearer (\S+)$/)?.[1];
    const agent = bearer && agents?.sessionOf(bearer);
    if (agent) c.set("agentSession", agent);
    else if (!(await hasSession(c, auth.secret))) return refuse(c);
    await next();
  });

/** Refuses agents' tokens, for what is the user's own: logging out, the password, first run. */
export const usersOnly = createMiddleware(async (c, next) => {
  if (c.get("agentSession")) return c.json({ error: "only the user can do this" }, 403);
  await next();
});

/**
 * Refuses agents' tokens on a request whose body sets a permission mode, at its top level (`permissionMode`, or `mode`
 * when creating a session) or in its `settings`: how freely agents run is the user's call. For a body that replaces
 * what's there, `current` gives the mode it has now, and an agent's body must keep it as it is. Goes after withBody.
 */
export const modesUsersOnly = (current?: (c: Context) => unknown) =>
  createMiddleware(async (c, next) => {
    const { body } = c.var as {
      body?: { permissionMode?: unknown; mode?: unknown; settings?: { permissionMode?: unknown } };
    };
    const mode = body?.permissionMode ?? body?.mode ?? body?.settings?.permissionMode;
    if (c.get("agentSession") && mode !== (current ? current(c) : undefined))
      return c.json({ error: "only the user can set permission modes" }, 403);
    await next();
  });
