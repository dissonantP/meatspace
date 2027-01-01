import {
  AccountId,
  ADD_ACCOUNT_TERMINAL,
  HOME_SPACE_ID,
  KeepAccountRequest,
  type Space,
  type Terminal,
} from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { HostError } from "../agents/host-exec";
import { hostOf, isMeatspaceHost, meatspaceHost } from "../agents/off-machine";
import { usersOnly } from "../auth/middleware";
import type { AccountsWork } from "../hosts/work";
import { withBody, withQuery } from "../http";
import type { AccountShare } from "../machines/account-share";
import { type TerminalBackend, TerminalRequestError, TerminalsUnavailableError } from "../terminals/backend";
import { AccountError } from "./files";
import type { AccountWatch } from "./watch";

export type AccountRoutesOptions = {
  /** The accounts of a host, if Meatspace can reach it at all. */
  accounts: (host: string) => AccountsWork | undefined;
  watch: AccountWatch;
  terminals: TerminalBackend;
  spaces: () => readonly Space[];
  /** The other machines, which this one's account goes to. */
  share?: AccountShare;
};

const Query = z.object({ host: z.string().min(1).optional() });

/**
 * /api/claude-accounts?host=: the Claude accounts saved on a host, switching to one (`POST /:id/switch`), removing
 * one (`DELETE /:id`), and `POST /add`, a terminal in which Claude's own login adds one. And `/machines`: how the other
 * machines are with this one's account, and keeping one on its own (`PUT /machines/:name`). The user's alone.
 */
export function claudeAccountRoutes({ accounts, watch, terminals, spaces, share }: AccountRoutesOptions) {
  const on = (host: string) => {
    const found = accounts(host);
    if (!found) throw new AccountError(`${host} has no command prefix in settings, so nothing can run there`);
    return found;
  };
  const id = (c: Context) => {
    const parsed = AccountId.safeParse(c.req.param("id"));
    if (!parsed.success) throw new AccountError("there's no such account saved");
    return parsed.data;
  };
  /** A space on the host, for a terminal there to be in. */
  const spaceOn = (host: string) => {
    if (isMeatspaceHost(host)) return HOME_SPACE_ID;
    const space = spaces().find((s) => hostOf(s.settings) === host);
    if (!space) throw new AccountError(`make a space on ${host} first: the login's terminal has to be in one`);
    return space.id;
  };

  return new Hono()
    .onError((e, c) => {
      if (e instanceof AccountError || e instanceof TerminalRequestError) return c.json({ error: e.message }, 400);
      if (e instanceof HostError || e instanceof TerminalsUnavailableError) return c.json({ error: e.message }, 503);
      throw e;
    })
    .get("/", usersOnly, withQuery(Query), async (c) => c.json(await watch.look(c.var.query.host ?? meatspaceHost())))
    .get("/machines", usersOnly, async (c) => c.json((await share?.list()) ?? { machines: [] }))
    .put("/machines/:name", usersOnly, withBody(KeepAccountRequest), async (c) => {
      if (!share) return c.notFound();
      await share.keepOwn(c.req.param("name"), c.var.body.own);
      return c.json(await share.list());
    })
    .post("/add", usersOnly, withQuery(Query), async (c) => {
      const { host = meatspaceHost() } = c.var.query;
      const spaceId = spaceOn(host);
      const start = await on(host).add();
      const terminal: Terminal = await terminals.spawn({ spaceId, name: ADD_ACCOUNT_TERMINAL, ...start });
      return c.json(terminal, 201);
    })
    .post("/:id/switch", usersOnly, withQuery(Query), async (c) => {
      const { host = meatspaceHost() } = c.var.query;
      const account = id(c);
      // So that the one there now is what the change is seen from.
      await watch.look(host);
      await on(host).switch(account);
      const now = await watch.look(host);
      if (isMeatspaceHost(host)) await share?.switched();
      return c.json(now);
    })
    .delete("/:id", usersOnly, withQuery(Query), async (c) => {
      await on(c.var.query.host ?? meatspaceHost()).remove(id(c));
      return c.body(null, 204);
    });
}
