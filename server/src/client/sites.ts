import { type ChildProcess, fork } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Hono } from "hono";
import { z } from "zod";
import { withBody, withQuery } from "../http";
import { writeJsonFile } from "../json-file";
import { SitesThere, WAIT_MS } from "../machines/sites-api";
import { failureOf } from "../machines/work-api";
import { attachmentsFolder } from "./attachments";
import type { ClientConfig } from "./config";
import { meatspaceFolder } from "./local-meatspace";
import { readKept, SiteMessages } from "./site-messages";
import type { FromSites, ToSites } from "./sites-process";

/** Before it's started again after it ended by itself, longer each time. */
const FIRST_WAIT_MS = 1000;
const LONGEST_WAIT_MS = 60_000;

/** Starts this program as the process that serves the Sites (sites-process.ts). */
const startProcess = () => fork(process.argv[1] as string, ["sites"]);

function end(target: number) {
  // -1 would be every process there is.
  if (!Number.isInteger(target) || Math.abs(target) < 2) return;
  try {
    process.kill(target, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/**
 * The Sites of the spaces on this machine. They're served, and their handlers and commands run, by a process of its
 * own, started by `update` while there are any, so nothing a Site does ends the client and its agents. That's against accidents: it
 * runs as the same account. What the server said of them is kept in `<client's folder>/sites.json`.
 */
export class ClientSites {
  private readonly file: string;
  private readonly storage: string;
  private there: SitesThere | undefined;
  readonly messages: SiteMessages;
  private child: ChildProcess | undefined;
  private again: NodeJS.Timeout | undefined;
  private wait = FIRST_WAIT_MS;
  private stopped = false;

  constructor(
    dir: string,
    private readonly config: () => ClientConfig,
    private readonly log: (line: string) => void,
    private readonly start: () => ChildProcess = startProcess,
  ) {
    this.file = join(dir, "sites.json");
    this.storage = join(dir, "site-storage");
    this.messages = new SiteMessages(dir, log);
    this.there = readKept(this.file, SitesThere, log);
  }

  set(there: SitesThere) {
    if (isDeepStrictEqual(there, this.there)) return;
    writeJsonFile(this.file, there);
    this.there = there;
    this.update();
  }

  /** Has the process serve what there is now, by the config as it is now. */
  update() {
    if (this.stopped) return;
    if (!this.there?.sites.length) return this.end();
    if (this.child) return this.tell(this.child);
    if (!this.again) this.run();
  }

  /** Serves none any more. */
  remove() {
    this.there = undefined;
    rmSync(this.file, { force: true });
    this.end();
  }

  /** Forgets the server's Sites, what their pages kept and their messages, which this machine isn't any more. */
  clear() {
    this.remove();
    rmSync(this.storage, { recursive: true, force: true });
    this.messages.clear();
  }

  stop() {
    this.stopped = true;
    this.end();
  }

  private end() {
    clearTimeout(this.again);
    this.again = undefined;
    const { child } = this;
    this.child = undefined;
    child?.kill();
  }

  private tell(child: ChildProcess) {
    const { folders, sitesListen: listen, meatspace } = this.config();
    const installed = meatspaceFolder(meatspace);
    this.send(child, {
      type: "serve",
      listen,
      served: {
        there: this.there,
        folders,
        attachments: attachmentsFolder(),
        storage: this.storage,
        ...(installed && { installed }),
      },
    });
  }

  private send(child: ChildProcess, message: ToSites) {
    // It may just have ended, which is dealt with below.
    if (child.connected) child.send(message, () => undefined);
  }

  private run() {
    const child = this.start();
    const started = Date.now();
    this.child = child;
    /** What runs for the Sites. The process ends it as it ends, unless it's killed or runs out of memory. */
    const running = new Set<number>();
    child.once("exit", () => {
      for (const target of running) end(target);
    });
    child.on("message", (message: FromSites) => {
      if (message.type === "log") return this.log(`Sites: ${message.line}`);
      if (message.type === "process") {
        if (message.running) running.add(message.target);
        else running.delete(message.target);
        return;
      }
      let error: string | undefined;
      try {
        this.messages.add(message.space, message.text);
      } catch (e) {
        error = (e as Error).message;
      }
      this.send(child, { type: "kept", call: message.call, error });
    });
    let gone = false;
    const onGone = (why: string) => {
      if (gone) return;
      gone = true;
      if (this.child !== child) return;
      this.child = undefined;
      if (Date.now() - started > LONGEST_WAIT_MS) this.wait = FIRST_WAIT_MS;
      this.log(`Sites: ${why}; started again in ${this.wait / 1000} s`);
      this.again = setTimeout(() => {
        this.again = undefined;
        this.update();
      }, this.wait);
      this.wait = Math.min(this.wait * 2, LONGEST_WAIT_MS);
    };
    child.once("error", (e) => onGone(e.message));
    child.once("exit", (code, signal) => onGone(`their process ended (${signal ?? `code ${code}`})`));
    this.tell(child);
  }
}

/** The requests in ../machines/sites-api.ts. */
export const sitesRoutes = (sites: ClientSites) =>
  new Hono()
    .onError((e, c) => c.json(failureOf(e), 400))
    .put("/", withBody(SitesThere), (c) => {
      sites.set(c.var.body);
      return c.body(null, 204);
    })
    .delete("/", (c) => {
      sites.remove();
      return c.body(null, 204);
    })
    .get("/messages", withQuery(z.object({ after: z.coerce.number().int().min(0) })), async (c) => {
      const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(WAIT_MS)]);
      return c.json(await sites.messages.after(c.var.query.after, signal));
    })
    .delete("/messages/:id", (c) => {
      sites.messages.taken(c.req.param("id"));
      return c.body(null, 204);
    });
