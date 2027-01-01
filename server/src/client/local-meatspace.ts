import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { LINK_PATH } from "@meatspace/shared";
import { Hono } from "hono";
import { linkSocketPath } from "../net/link-socket-path";
import type { ClientConfig } from "./config";

// A Meatspace that runs on this machine, by the same account, which the one this client works for can link to. Its
// link socket (../net/link-socket.ts) is passed on, and nothing else of it.

/** Its config folder: the one the owner named, else its service's, else where an install keeps it by default. */
export function meatspaceFolder(named?: string, home = homedir(), env = process.env): string | undefined {
  if (named) return named;
  const config = env.XDG_CONFIG_HOME || join(home, ".config");
  const unit = join(config, "systemd", "user", "meatspace.service");
  if (existsSync(unit)) {
    const set = readFileSync(unit, "utf8").match(/^Environment="?MEATSPACE_CONFIG=([^"\n]+)"?$/m)?.[1];
    if (set) return set;
  }
  const usual = join(config, "meatspace");
  return existsSync(join(usual, "settings.json")) || existsSync(linkSocketPath(usual)) ? usual : undefined;
}

const answers = (path: string) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

/**
 * Whether there's a Meatspace here and it can be linked to; undefined if there's none. Terminals off keeps it out too:
 * through its link the other side can have its agents run anything.
 */
export async function meatspaceHere({
  meatspace,
  meatspaceLink,
  terminals,
}: ClientConfig): Promise<"reachable" | "unreachable" | undefined> {
  const folder = meatspaceFolder(meatspace);
  if (folder === undefined) return undefined;
  if (!meatspaceLink || !terminals) return "unreachable";
  return (await answers(linkSocketPath(folder))) ? "reachable" : "unreachable";
}

/** `/linked/v1/…`, passed on to its link socket, as it came. */
export const linkedRoutes = (config: ClientConfig) =>
  new Hono().all(`${LINK_PATH}/*`, async (c) => {
    // None, or one its owner keeps out, is a no; one that doesn't answer (restarting, say) is worth asking again.
    const folder = meatspaceFolder(config.meatspace);
    if (folder === undefined || !config.meatspaceLink || !config.terminals)
      return c.json({ error: "no Meatspace can be linked to on that machine" }, 404);
    const path = new URL(c.req.url).pathname.replace(/^.*(?=\/v1\/)/, "");
    const body = c.req.method === "GET" ? undefined : Buffer.from(await c.req.arrayBuffer());
    const socketPath = linkSocketPath(folder);
    return new Promise<Response>((resolve) => {
      const headers = { "content-type": "application/json", ...(body && { "content-length": String(body.length) }) };
      const req = request({ socketPath, path, method: c.req.method, headers, timeout: 60_000 }, (res) =>
        resolve(
          new Response(Readable.toWeb(res) as ReadableStream, {
            status: res.statusCode ?? 503,
            headers: { "content-type": res.headers["content-type"] ?? "application/json" },
          }),
        ),
      );
      req.on("timeout", () => req.destroy(new Error("it took too long")));
      // Read on the other side, where "here" and this machine's paths mean nothing.
      req.on("error", (e) => {
        console.error(`the Meatspace here didn't answer: ${e.message}`);
        resolve(c.json({ error: "the Meatspace on that machine isn't answering" }, 503) as Response);
      });
      req.end(body);
    });
  });
