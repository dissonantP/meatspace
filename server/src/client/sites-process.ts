import type { Server } from "node:http";
import { createAdaptorServer } from "@hono/node-server";
import { MESSAGE_CHARS } from "../machines/sites-api";
import { watchProcesses } from "../site/processes";
import { addressOf } from "./config";
import { type Served, siteApp } from "./site-app";

// The process that serves the Sites here (see sites.ts), which it hears from and tells over IPC.

export type ToSites =
  | { type: "serve"; served: Served; listen: string }
  /** The message sent with `call` is kept for the server, unless there's an `error`. */
  | { type: "kept"; call: number; error?: string | undefined };

export type FromSites =
  | { type: "log"; line: string }
  | { type: "message"; call: number; space: string; text: string }
  /** Something that runs for a Site started or ended (see ../site/processes.ts). */
  | { type: "process"; target: number; running: boolean };

/** How many messages may be on their way to the client at once: it holds the agents, and Sites mustn't fill its memory. */
const MOST_AT_ONCE = 20;

/** Before it tries again to listen: the address can come up later than the client, that of Docker's network say. */
const AGAIN_MS = 10_000;

/** Serves what it's told to until the client that started it is gone, which it doesn't outlive. */
export function serveSites() {
  const say = (message: FromSites) => process.connected && process.send?.(message);
  const log = (line: string) => say({ type: "log", line });
  let served: Served = { folders: [], attachments: "", storage: "" };

  watchProcesses((target, running) => say({ type: "process", target, running }));

  let calls = 0;
  const waiting = new Map<number, (error?: string) => void>();
  const keep = async (space: string, text: string) => {
    // It's whatever the handler's code gave.
    if (typeof text !== "string" || text.length > MESSAGE_CHARS)
      throw new Error(`a message is text, of at most ${MESSAGE_CHARS} characters`);
    if (waiting.size >= MOST_AT_ONCE) throw new Error("too many messages at once: try again later");
    await new Promise<void>((resolve, reject) => {
      const call = ++calls;
      waiting.set(call, (error) => (error === undefined ? resolve() : reject(new Error(error))));
      say({ type: "message", call, space, text });
    });
  };

  const app = siteApp(() => served, keep);
  let listening: { at: string; server?: Server; again?: NodeJS.Timeout } | undefined;
  const listen = (at: string) => {
    if (listening?.at === at) return;
    clearTimeout(listening?.again);
    listening?.server?.close();
    listening?.server?.closeAllConnections();
    const mine: NonNullable<typeof listening> = { at };
    listening = mine;
    let said: string | undefined;
    const attempt = () => {
      const server = createAdaptorServer({ fetch: app.fetch }) as Server;
      mine.server = server;
      server.once("error", (e) => {
        if (listening !== mine) return;
        if (said !== e.message) log(`can't be served at ${at} yet: ${e.message}`);
        said = e.message;
        mine.again = setTimeout(attempt, AGAIN_MS);
      });
      server.listen(addressOf(at), () => log(`served at http://${at}`));
    };
    attempt();
  };

  process.on("message", (message: ToSites) => {
    if (message.type === "serve") {
      served = message.served;
      return listen(message.listen);
    }
    waiting.get(message.call)?.(message.error);
    waiting.delete(message.call);
  });
  // With all that runs for the Sites, which ends as this does.
  process.once("disconnect", () => process.exit());
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => process.exit());
}
