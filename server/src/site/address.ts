import { createHmac, timingSafeEqual } from "node:crypto";
import { SITE_SANDBOX } from "@meatspace/shared";

// The addresses of Sites on other machines: `<the machine's address for Sites>/<space id>/<token>/<page>`. Their pages
// come from a machine that isn't trusted, so they're shown as from nowhere (`ISOLATED`), and the browser sends no login
// with what they ask for: the token in the address is what lets them. Meatspace makes it for whoever is logged in, and
// the machine's client checks it by itself.

/** How long an address works; its page then has to be opened from Meatspace again. */
const LASTS_MS = 7 * 24 * 60 * 60_000;

const hmac = (key: string, what: string[]) => createHmac("sha256", key).update(JSON.stringify(what)).digest("hex");

/**
 * What signs the addresses of the Sites on `host`. That machine is given it, so it's made from `secret`, the one that
 * signs Meatspace's login, one way, and is good for that machine's Sites only. It changes when the password does.
 */
export const sitesKey = (secret: string, host: string) => hmac(secret, ["site addresses", host]);

/**
 * What signs the addresses of this Meatspace's own Sites over one link, which only this one ever has. `of` says which
 * link, who is at its other end and since when (see linked/sites.ts). Kept apart from every machine's key.
 */
export const linkSitesKey = (secret: string, of: string[]) => hmac(secret, ["link site addresses", ...of]);

/** Lets its holder use the space's Site, for a week or until `key` changes. */
export function siteToken(key: string, spaceId: string): string {
  const until = String(Date.now() + LASTS_MS);
  return `${until}-${hmac(key, [spaceId, until])}`;
}

export function validToken(key: string, spaceId: string, token: string): boolean {
  const [until = "", signature = ""] = token.split("-", 2);
  const [given, right] = [signature, hmac(key, [spaceId, until])].map((s) => Buffer.from(s)) as [Buffer, Buffer];
  return given.length === right.length && timingSafeEqual(given, right) && Number(until) > Date.now();
}

/**
 * What every answer at such an address says. Sandboxed without `allow-same-origin`, a page has an origin of its own
 * that nothing else has: it can't read or act on Meatspace or another Site, and the browser gives it no cookies or storage
 * (the client stands in for the latter, ../client/page-storage.ts). What it
 * opens in a new tab is an ordinary page.
 */
export const ISOLATED = {
  "content-security-policy": `sandbox ${SITE_SANDBOX}`,
  // The address is a key.
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};
