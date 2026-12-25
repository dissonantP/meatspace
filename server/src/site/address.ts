import { createHmac, timingSafeEqual } from "node:crypto";
import { siteViewPath } from "@meatspace/shared";

/** How long an address works; its page then goes back through the login for a new one. */
const LASTS_MS = 7 * 24 * 60 * 60_000;

/**
 * The addresses of Sites on other machines. Their pages come from a machine that isn't trusted, so they're shown as
 * from nowhere (`ISOLATED`), and the browser sends no login with what they ask for: the address itself is what lets
 * them. It holds for one Site on one machine, a week, and as long as the password isn't changed.
 */
export class SiteAddresses {
  /** `secret`: the one that signs the login. */
  constructor(private readonly secret: () => string) {}

  /** Where the space's Site on `host` is served, for whoever is logged in now. */
  make(spaceId: string, host: string): string {
    const until = String(Date.now() + LASTS_MS);
    return siteViewPath(spaceId, `${until}-${this.sign(spaceId, host, until)}`);
  }

  valid(spaceId: string, host: string, token: string): boolean {
    const [until = "", signature = ""] = token.split("-", 2);
    const [given, right] = [signature, this.sign(spaceId, host, until)].map((s) => Buffer.from(s)) as [Buffer, Buffer];
    return given.length === right.length && timingSafeEqual(given, right) && Number(until) > Date.now();
  }

  private sign(spaceId: string, host: string, until: string) {
    return createHmac("sha256", this.secret())
      .update(JSON.stringify(["site address", spaceId, host, until]))
      .digest("hex");
  }
}

/**
 * What every answer at such an address says. Sandboxed without `allow-same-origin`, a page has an origin of its own
 * that nothing else has: it can't read or act on Meatspace or another Site, and has no cookies or storage. What it
 * opens in a new tab is an ordinary page.
 */
export const ISOLATED = {
  "content-security-policy":
    "sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox",
  // The address is a key.
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};
