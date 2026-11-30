import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** `<config>/script-token`: what host scripts present to post messages to spaces' agents (see scriptRoutes). */
export const scriptTokenPath = (configDir: string) => join(configDir, "script-token");

/**
 * The token for host scripts, kept in a file only the login user can read (0600, in the private config folder) and made
 * on first start. It's good for the script route alone, not the rest of the API. Read per request, so replacing the
 * file changes the token without a restart; a file that's gone or empty matches nothing.
 */
export class ScriptToken {
  private readonly path: string;
  constructor(configDir: string) {
    this.path = scriptTokenPath(configDir);
    mkdirSync(configDir, { recursive: true });
    try {
      writeFileSync(this.path, `${randomBytes(32).toString("base64url")}\n`, { mode: 0o600, flag: "wx" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    chmodSync(this.path, 0o600);
  }

  matches(given: string): boolean {
    let token: string;
    try {
      token = readFileSync(this.path, "utf8").trim();
    } catch {
      return false;
    }
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    return token !== "" && a.length === b.length && timingSafeEqual(a, b);
  }
}
