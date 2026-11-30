import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateSignedCookie } from "hono/cookie";
import { SESSION_COOKIE } from "./session";
import { Auth } from "./store";

export const TEST_PASSWORD = "correct horse";

/** A fresh config dir with TEST_PASSWORD set. */
export async function makeTestConfig(): Promise<string> {
  const configDir = mkdtempSync(join(tmpdir(), "meatspace-config-"));
  await new Auth(configDir).setPassword(TEST_PASSWORD);
  return configDir;
}

export const makeTestAuth = async () => new Auth(await makeTestConfig());

/** A `cookie` header value for a session expiring at `expiresAt`, signed with `secret`. */
export const sessionCookie = (secret: string, expiresAt: number) =>
  generateSignedCookie(SESSION_COOKIE, String(expiresAt), secret);
