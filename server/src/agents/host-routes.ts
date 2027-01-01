import { AgentCliLoginRequest, AgentCliStatus, HostId, HostSettings, MachineLevel } from "@meatspace/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError, z } from "zod";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
import { SpaceNotFoundError, type SpaceStore } from "../spaces/store";
import { TerminalRequestError, TerminalsUnavailableError } from "../terminals/backend";
import type { HostAdmin } from "./host-admin";
import { HostError } from "./host-exec";
import type { AgentLogins } from "./logins";
import { ConflictError, NotFoundError } from "./manager";
import { hostOf } from "./off-machine";

/** The `:name` path param, checked as a host name. */
const hostParam = (name: string) => {
  if (!HostId.safeParse(name).success) throw new HTTPException(400, { message: "invalid machine name" });
  return name;
};

/**
 * Admin › Ephemeral environments under /api/hosts: list, add or change one (PUT), set what its agents may do (PUT level), remove one,
 * and Check one. Their commands run on this machine, so changing and checking hosts is the user's alone.
 */
export const hostRoutes = (hosts: HostAdmin, environments?: { has(name: string): boolean }) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
      if (e instanceof NotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof ConflictError) return c.json({ error: e.message }, 409);
      throw e;
    })
    // Why there's no connection can be another machine's own words, which agents aren't given as if they were ours.
    .get("/", (c) =>
      c.json(
        hosts.list().map((h) => (h.error && c.get("agentSession") ? { ...h, error: "it can't be reached now" } : h)),
      ),
    )
    // `If-None-Match: *` only adds: a host of that name already there is a 409.
    .put("/:name", usersOnly, withBody(HostSettings), async (c) => {
      const name = hostParam(c.req.param("name"));
      if (environments?.has(name) && !c.var.body.client)
        throw new ConflictError(`${name} is an ephemeral environment: it's reached with the client`);
      await hosts.wake(name, c.var.body);
      return c.json(hosts.save(name, c.var.body, { onlyNew: c.req.header("if-none-match") === "*" }));
    })
    .put("/:name/level", usersOnly, withBody(z.object({ level: MachineLevel })), (c) =>
      c.json(hosts.setLevel(hostParam(c.req.param("name")), c.var.body.level)),
    )
    .delete("/:name", usersOnly, async (c) => {
      const name = hostParam(c.req.param("name"));
      if (environments?.has(name))
        throw new ConflictError(`${name} is an ephemeral environment: delete the environment instead`);
      await hosts.wake(name);
      hosts.remove(name);
      return c.body(null, 204);
    })
    .post("/:name/check", usersOnly, async (c) => c.json(await hosts.check(hostParam(c.req.param("name")))));

/**
 * Agent CLIs under /api/agent-clis: each one's status on this machine, found afresh (calls that come
 * while a detection runs share it), and `POST /:id/login`, a terminal in a space running that CLI's
 * login on the space's host.
 */
export const agentCliRoutes = (logins: AgentLogins, spaces: SpaceStore) => {
  let running: ReturnType<AgentLogins["check"]> | undefined;
  return new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      if (e instanceof NotFoundError || e instanceof SpaceNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof TerminalRequestError) return c.json({ error: e.message }, 400);
      if (e instanceof HostError || e instanceof TerminalsUnavailableError) return c.json({ error: e.message }, 503);
      throw e;
    })
    .get("/", async (c) => {
      running ??= logins.check().finally(() => {
        running = undefined;
      });
      return c.json(await running);
    })
    .post("/:id/login", usersOnly, withBody(AgentCliLoginRequest), async (c) => {
      const cli = AgentCliStatus.shape.id.safeParse(c.req.param("id"));
      if (!cli.success) throw new NotFoundError(`no agent CLI ${c.req.param("id")}`);
      const { spaceId } = c.var.body;
      if (!spaces.has(spaceId)) throw new SpaceNotFoundError(`no space ${spaceId}`);
      return c.json(await logins.open(cli.data, spaceId, hostOf(spaces.get(spaceId).settings)), 201);
    });
};
