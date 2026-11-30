import { AgentCliLoginRequest, AgentCliStatus, HostId, HostSettings } from "@meatspace/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { type Approve, commandsApproved } from "../agent-api/approval";
import { withBody } from "../http";
import { SpaceNotFoundError, type SpaceStore } from "../spaces/store";
import { TerminalRequestError } from "../terminals/backend";
import type { HostAdmin } from "./host-admin";
import { quote } from "./host-exec";
import type { AgentLogins } from "./logins";
import { ConflictError, NotFoundError } from "./manager";

/** The `:name` path param, checked as a host name. */
const hostParam = (name: string) => {
  if (!HostId.safeParse(name).success) throw new HTTPException(400, { message: "invalid host name" });
  return name;
};

/** Words as a sh command line, quoting those that need it. */
const commandLine = (words: readonly string[]) =>
  words.map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : quote(w))).join(" ");

/**
 * The prefix and command a host's settings set, if either is new or changed from what host `name` has, for the user
 * to approve: both run on this machine (the command through the prefix).
 */
function newCommands(hosts: HostAdmin, name: string, { command, prefix = [] }: HostSettings) {
  const current = hosts.list().find((h) => h.name === name);
  const same = (a: readonly string[], b: readonly string[] = []) => commandLine(a) === commandLine(b);
  if (current && same(command, current.command) && same(prefix, current.prefix)) return undefined;
  const lines = [
    ...(prefix.length ? [`# runs commands on ${name} through\n${commandLine(prefix)}`] : []),
    `# starts ${name}'s agent\n${commandLine(command)}`,
  ];
  return { title: `${current ? "Change" : "Save"} host “${name}”`, commands: [lines.join("\n")] };
}

/**
 * Admin › Hosts under /api/hosts: list, add or change one (PUT), remove one, and Check one. A prefix or command an
 * agent sets waits for the user's `approve`.
 */
export const hostRoutes = (hosts: HostAdmin, approve: Approve) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
      if (e instanceof NotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof ConflictError) return c.json({ error: e.message }, 409);
      throw e;
    })
    .get("/", (c) => c.json(hosts.list()))
    // `If-None-Match: *` only adds: a host of that name already there is a 409.
    .put(
      "/:name",
      withBody(HostSettings),
      commandsApproved<HostSettings, "/:name">(approve, (c) =>
        newCommands(hosts, hostParam(c.req.param("name")), c.var.body),
      ),
      async (c) =>
        c.json(
          hosts.save(hostParam(c.req.param("name")), c.var.body, {
            onlyNew: c.req.header("if-none-match") === "*",
          }),
        ),
    )
    .delete("/:name", (c) => {
      hosts.remove(hostParam(c.req.param("name")));
      return c.body(null, 204);
    })
    .post("/:name/check", async (c) => c.json(await hosts.check(hostParam(c.req.param("name")))));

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
      throw e;
    })
    .get("/", async (c) => {
      running ??= logins.check().finally(() => {
        running = undefined;
      });
      return c.json(await running);
    })
    .post("/:id/login", withBody(AgentCliLoginRequest), async (c) => {
      const cli = AgentCliStatus.shape.id.safeParse(c.req.param("id"));
      if (!cli.success) throw new NotFoundError(`no agent CLI ${c.req.param("id")}`);
      const { spaceId } = c.var.body;
      if (!spaces.has(spaceId)) throw new SpaceNotFoundError(`no space ${spaceId}`);
      return c.json(await logins.open(cli.data, spaceId, spaces.get(spaceId).settings.host), 201);
    });
};
