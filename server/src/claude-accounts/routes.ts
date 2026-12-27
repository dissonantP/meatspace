import {
  AccountId,
  ADD_ACCOUNT_TERMINAL,
  HOME_SPACE_ID,
  LOCAL_HOST,
  type Space,
  type Terminal,
} from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { HostError } from "../agents/host-exec";
import { usersOnly } from "../auth/middleware";
import type { AccountsWork } from "../hosts/work";
import { withQuery } from "../http";
import { type TerminalBackend, TerminalRequestError } from "../terminals/backend";
import { AccountError } from "./files";
import type { AccountWatch } from "./watch";

export type AccountRoutesOptions = {
  /** The accounts of a host, if Meatspace can reach it at all. */
  accounts: (host: string) => AccountsWork | undefined;
  watch: AccountWatch;
  terminals: TerminalBackend;
  spaces: () => readonly Space[];
};

const Query = z.object({ host: z.string().min(1).default(LOCAL_HOST) });

/**
 * /api/claude-accounts?host=: the Claude accounts saved on a host, switching to one (`POST /:id/switch`), removing
 * one (`DELETE /:id`), and `POST /add`, a terminal in which Claude's own login adds one. The user's alone.
 */
export function claudeAccountRoutes({ accounts, watch, terminals, spaces }: AccountRoutesOptions) {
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
    if (host === LOCAL_HOST) return HOME_SPACE_ID;
    const space = spaces().find((s) => s.settings.host === host);
    if (!space) throw new AccountError(`make a space on ${host} first: the login's terminal has to be in one`);
    return space.id;
  };

  return new Hono()
    .onError((e, c) => {
      if (e instanceof AccountError || e instanceof TerminalRequestError) return c.json({ error: e.message }, 400);
      if (e instanceof HostError) return c.json({ error: e.message }, 503);
      throw e;
    })
    .get("/", usersOnly, withQuery(Query), async (c) => c.json(await watch.look(c.var.query.host)))
    .post("/add", usersOnly, withQuery(Query), async (c) => {
      const { host } = c.var.query;
      const spaceId = spaceOn(host);
      const start = await on(host).add();
      const terminal: Terminal = await terminals.spawn({ spaceId, name: ADD_ACCOUNT_TERMINAL, ...start });
      return c.json(terminal, 201);
    })
    .post("/:id/switch", usersOnly, withQuery(Query), async (c) => {
      const { host } = c.var.query;
      const account = id(c);
      // So that the one there now is what the change is seen from.
      await watch.look(host);
      await on(host).switch(account);
      return c.json(await watch.look(host));
    })
    .delete("/:id", usersOnly, withQuery(Query), async (c) => {
      await on(c.var.query.host).remove(id(c));
      return c.body(null, 204);
    });
}
