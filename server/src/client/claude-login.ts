import { Hono } from "hono";
import { BusyError } from "../claude-accounts/files";
import { claudeAccounts } from "../claude-accounts/here";
import { LentLogin, type LoginAnswer } from "../machines/login-api";
import { readCapped } from "./capped";
import { loadClientConfig } from "./config";

/** A login is a few KB. */
const MOST_BYTES = 64 * 1024;

/** One after the other, over all connections, in the order they came: none must land after the word to give it back. */
let last: Promise<unknown> = Promise.resolve();

/**
 * `/claude-login` (see ../machines/login-api.ts): the login this machine's Claude is to use, or its own again. `dir` is
 * the client's own folder. Nothing that goes wrong is told or logged but as a word: it could quote the login.
 */
export function claudeLoginRoutes(dir: string, onChange: () => void) {
  const settle = (run: () => Promise<LoginAnswer["did"]>): Promise<LoginAnswer> => {
    const done = last.then(async () => {
      try {
        const did = await run();
        if (did === "switched" || did === "gave-back") onChange();
        return { did };
      } catch (e) {
        return { did: e instanceof BusyError ? ("busy" as const) : ("failed" as const) };
      }
    });
    last = done;
    return done;
  };
  // As it is now: its owner may have just turned it off.
  const allowed = () => loadClientConfig(dir)?.claudeAccounts === true;
  return new Hono()
    .put("/", async (c) => {
      const body = readCapped(c.req.raw, MOST_BYTES).catch(() => undefined);
      return c.json(
        await settle(async () => {
          const login = LentLogin.safeParse(JSON.parse((await body) ?? ""));
          return login.success ? claudeAccounts().borrow(login.data, allowed) : "failed";
        }),
      );
    })
    .delete("/", async (c) => c.json(await settle(() => claudeAccounts().giveBack())));
}
