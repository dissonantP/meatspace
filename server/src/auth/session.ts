import type { Context } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { parseSigned } from "hono/utils/cookie";

// The cookie's value is only its expiry time (ms since the epoch), signed with the secret,
// so there is no session store and a restart doesn't log anyone out.
export const SESSION_COOKIE = "meatspace_session";
/** The cookie's name before the rename: still accepted, so a browser logged in then stays logged in. */
const LEGACY_SESSION_COOKIE = "meatstick_session";
export const SESSION_DAYS = 30;

/**
 * Whether the browser reached us over https: directly, or through a proxy (Traefik) that says so
 * in X-Forwarded-Proto, which Traefik sets to `wss` rather than `https` on a WebSocket upgrade.
 * Decides the Secure cookie and the scheme a terminal socket's Origin must have.
 */
export const viaHttps = (directHttps: boolean, forwardedProto: string | string[] | undefined) =>
  directHttps || forwardedProto === "https" || forwardedProto === "wss";

const isHttps = (c: Context) => viaHttps(new URL(c.req.url).protocol === "https:", c.req.header("x-forwarded-proto"));

export async function startSession(c: Context, secret: string) {
  const maxAge = SESSION_DAYS * 24 * 60 * 60;
  await setSignedCookie(c, SESSION_COOKIE, String(Date.now() + maxAge * 1000), secret, {
    path: "/",
    httpOnly: true,
    secure: isHttps(c),
    sameSite: "Strict",
    maxAge,
  });
}

export function endSession(c: Context) {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  deleteCookie(c, LEGACY_SESSION_COOKIE, { path: "/" });
}

/** True if the request carries an untampered, unexpired session cookie. */
export async function hasSession(c: Context, secret: string): Promise<boolean> {
  const [current, legacy] = await Promise.all(
    [SESSION_COOKIE, LEGACY_SESSION_COOKIE].map((name) => getSignedCookie(c, secret, name)),
  );
  return unexpired(current) || unexpired(legacy);
}

/** hasSession for a raw Cookie header, where there is no Hono context (a WebSocket upgrade). */
export async function hasSessionCookie(cookieHeader: string | undefined, secret: string): Promise<boolean> {
  if (!cookieHeader) return false;
  const [current, legacy] = await Promise.all(
    [SESSION_COOKIE, LEGACY_SESSION_COOKIE].map(async (name) => (await parseSigned(cookieHeader, secret, name))[name]),
  );
  return unexpired(current) || unexpired(legacy);
}

const unexpired = (expiresAt: string | false | undefined) =>
  typeof expiresAt === "string" && Number(expiresAt) > Date.now();
