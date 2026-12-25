import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";

/** What `npm run build` packed for other machines (scripts/pack-client.ts); the same from server/src and server/dist. */
const PACKED = join(import.meta.dirname, import.meta.dirname.endsWith("dist") ? "." : "../../dist", "machines");

const FILES = {
  "install.sh": "text/x-shellscript; charset=utf-8",
  "client.tar.gz": "application/gzip",
  /** For a client that updates itself, which asks. */
  release: "application/json",
};

/**
 * The client's install script and the client, under /machines, for a machine to get before it's paired. Outside the
 * login: they're the same for everyone and say nothing about this server.
 */
export function clientDownloads(folder = PACKED) {
  const app = new Hono();
  for (const [name, type] of Object.entries(FILES))
    app.get(`/${name}`, (c) => {
      const file = join(folder, name);
      if (!existsSync(file)) return c.text("this Meatspace wasn't built with its client: npm run build", 404);
      return c.body(readFileSync(file), 200, {
        "content-type": type,
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
      });
    });
  return app;
}
