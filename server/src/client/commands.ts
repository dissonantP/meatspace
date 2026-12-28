import { Hono } from "hono";
import { resolveWorkingFolder } from "../agents/registry";
import { CommandRequest } from "../machines/commands-api";
import { failureOf } from "../machines/work-api";
import { runCommand } from "../tasks/command";
import { type ClientConfig, loadClientConfig } from "./config";

/** The commands running here for the server: they end with the client. */
export class Commands {
  private readonly stops = new Set<AbortController>();

  async run({ command, cwd, timeoutMs }: CommandRequest, folders: readonly string[], asked: AbortSignal) {
    const at = resolveWorkingFolder(cwd, folders);
    const stop = new AbortController();
    this.stops.add(stop);
    try {
      const signal = AbortSignal.any([asked, stop.signal]);
      return await runCommand({ command, cwd: at, ...(timeoutMs && { timeoutMs }), signal });
    } finally {
      this.stops.delete(stop);
    }
  }

  stopAll() {
    for (const stop of this.stops) stop.abort();
  }
}

/** The request in ../machines/commands-api.ts. */
export const commandRoutes = (commands: Commands, config: ClientConfig, dir: string) =>
  new Hono()
    .onError((e, c) => c.json(failureOf(e), 400))
    .post("/", async (c) => {
      // As it is now: its owner may have just turned them off, and `config` is looked at only now and then.
      if (!(loadClientConfig(dir) ?? config).terminals)
        return c.json({ error: "terminals are off on this machine, and so are commands" }, 403);
      const request = CommandRequest.parse(await c.req.json());
      return c.json(await commands.run(request, config.folders, c.req.raw.signal));
    });
