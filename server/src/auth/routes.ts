import { timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  ChangePasswordRequest,
  LoginRequest,
  PASSWORD_TOO_SHORT,
  SetupPasswordRequest,
  type SetupStatus,
} from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ZodError, ZodType } from "zod";
import { usersOnly } from "./middleware";
import { endSession, startSession } from "./session";
import type { Auth } from "./store";

/** Slows down password guessing. */
const WRONG_PASSWORD_DELAY_MS = 1000;

/**
 * Allows one password check at a time, held for a second after a wrong one. Attempts during a
 * check are refused rather than queued, so parallel guessing is no faster than sequential and
 * a flood can't pile up memory or lock the owner out for longer than it lasts.
 */
function passwordChecker(auth: Auth) {
  let busy = false;
  return async (password: string): Promise<"ok" | "wrong" | "busy"> => {
    if (busy) return "busy";
    busy = true;
    try {
      if (await auth.check(password)) return "ok";
      await sleep(WRONG_PASSWORD_DELAY_MS);
      return "wrong";
    } finally {
      busy = false;
    }
  };
}

/** Unauthenticated routes don't buffer and hash arbitrarily large bodies. */
const smallBody = bodyLimit({ maxSize: 4096 });

const parseBody = async <T>(c: Context, schema: ZodType<T>) => schema.safeParse(await c.req.json().catch(() => null));

/** A 400 for a body that didn't parse: the password rule when that's what failed, else `expected`. */
const badBody = (c: Context, error: ZodError, expected: string) =>
  c.json({ error: error.issues.some((i) => i.message === PASSWORD_TOO_SHORT) ? PASSWORD_TOO_SHORT : expected }, 400);

const sameToken = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

export type AuthRouteOptions = {
  /** Runs after a logout or password change ends sessions, e.g. to close open terminal sockets. */
  onLogout?: () => void;
  /** The one-time token in the setup link the server printed; main makes one only while there's no password. */
  setupToken?: string;
  /** Whether an agent CLI Meatspace can run is ready, which first run's Start needs. */
  cliReady?: () => Promise<boolean>;
  /** Told of each sign-in with the password, for what it says of the address. */
  onSignIn?: (c: Context) => void;
};

/**
 * Logging in, logging out, changing the password and first run. `open` works without a session:
 * login, first run's status, and setting its password with the setup link's token, once.
 * `session` needs one.
 */
export function authRoutes(
  auth: Auth,
  { onLogout = () => {}, setupToken, cliReady = async () => true, onSignIn = () => {} }: AuthRouteOptions,
) {
  const checkPassword = passwordChecker(auth);
  let token = setupToken;

  const open = new Hono()
    .post("/login", smallBody, async (c) => {
      const body = await parseBody(c, LoginRequest);
      if (!body.success) return c.json({ error: "expected { password }" }, 400);
      const result = await checkPassword(body.data.password);
      if (result === "busy") return c.json({ error: "too many attempts, try again in a second" }, 429);
      if (result === "wrong") return c.json({ error: "wrong password" }, 401);
      await startSession(c, auth.secret);
      onSignIn(c);
      return c.body(null, 204);
    })
    .get("/setup", (c) => c.json({ firstRun: auth.firstRun(), passwordSet: auth.hasPassword() } satisfies SetupStatus))
    .post("/setup/password", smallBody, async (c) => {
      const body = await parseBody(c, SetupPasswordRequest);
      if (!body.success) return badBody(c, body.error, "expected { token, password }");
      if (auth.hasPassword()) return c.json({ error: "the password is already set" }, 409);
      if (!token || !sameToken(body.data.token, token)) return c.json({ error: "this setup link isn't valid" }, 403);
      // Used up before the first await, so two requests can't both set it.
      token = undefined;
      await auth.setPassword(body.data.password, { setupPending: true });
      await startSession(c, auth.secret);
      onSignIn(c);
      return c.body(null, 204);
    });

  const session = new Hono()
    .post("/logout", usersOnly, (c) => {
      endSession(c);
      onLogout();
      return c.body(null, 204);
    })
    // A new secret logs out every other browser; this one gets a session signed with it.
    .post("/account/password", usersOnly, smallBody, async (c) => {
      const body = await parseBody(c, ChangePasswordRequest);
      if (!body.success) return badBody(c, body.error, "expected { current, password }");
      const result = await checkPassword(body.data.current);
      if (result === "busy") return c.json({ error: "too many attempts, try again in a second" }, 429);
      // Not 401, which would mean this browser isn't logged in.
      if (result === "wrong") return c.json({ error: "wrong password" }, 403);
      await auth.setPassword(body.data.password);
      onLogout();
      await startSession(c, auth.secret);
      return c.body(null, 204);
    })
    .post("/setup/finish", usersOnly, async (c) => {
      if (!auth.firstRun()) return c.json({ error: "first run is over" }, 409);
      if (!(await cliReady())) return c.json({ error: "no agent CLI is ready" }, 409);
      auth.finishSetup();
      return c.body(null, 204);
    });

  return { open, session };
}
