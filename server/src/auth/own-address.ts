import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HttpsOrigin } from "@meatspace/shared";
import type { Context } from "hono";
import { writeJsonFile } from "../json-file";

const LOOPBACK = /^https:\/\/(localhost|127\.[\d.]+|[\w.-]+\.localhost)(:\d+)?$/;

/**
 * The https address this Meatspace's user reaches it at, by what their own browser says it is on a signed-in request:
 * told to the linked Meatspaces that may open its Sites, so nobody types it there.
 */
export class OwnAddress {
  private readonly file: string;
  private address: string | undefined;

  constructor(dataDir: string) {
    this.file = join(dataDir, "own-address.json");
    try {
      this.address = HttpsOrigin.parse(JSON.parse(readFileSync(this.file, "utf8")).address);
    } catch {
      // Not seen yet.
    }
  }

  get(): string | undefined {
    return this.address;
  }

  /**
   * Takes the address the request came in by. `signIn` replaces the one known: a new address needs one, as the cookie
   * is the old one's. Other requests only fill it in, so two addresses in use don't take turns.
   */
  seen(c: Context, { signIn = false } = {}) {
    if (this.address && !signIn) return;
    // Both the browser's own, which no page can set: only a page of the address itself sends this pair.
    if (c.req.header("sec-fetch-site") !== "same-origin") return;
    // A same-origin read has no Origin, only the page it came from.
    const from = c.req.header("origin") ?? URL.parse(c.req.header("referer") ?? "")?.origin;
    const origin = HttpsOrigin.safeParse(from);
    if (!origin.success || LOOPBACK.test(origin.data) || origin.data === this.address) return;
    this.address = origin.data;
    writeJsonFile(this.file, { address: this.address });
  }
}
