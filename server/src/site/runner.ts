import { DocNotFoundError } from "../spaces/docs";
import type { SpaceFiles } from "../spaces/space-files";
import { siteCommands } from "./commands";
import { runHandler } from "./handlers";

/** What runs for a site, on the machine its space is on. */
export interface SiteRunner {
  /**
   * Runs the handler `name` on the request (see handlers.ts); `send` gives the space's agent a message, and `mayWrite`
   * throws for a file of the space the handler isn't to write.
   */
  handler(
    name: string,
    request: Request,
    send: (text: string) => Promise<unknown>,
    mayWrite?: (path: string) => unknown,
  ): Promise<Response>;
  /** Runs the command `name` with `input` on its stdin; its output as it comes (see commands.ts). */
  command(name: string, input: Uint8Array<ArrayBuffer>): Promise<ReadableStream<Uint8Array>>;
  /** The output of the command's latest run. */
  latestRun(name: string): Promise<ReadableStream<Uint8Array>>;
}

/** Runs for the site in the folder `site` of the space whose folder is `root`, on this machine. */
export function siteRunner(files: SpaceFiles, root: string, site: string): SiteRunner {
  const commands = siteCommands(files, root, site);
  return {
    async handler(name, request, send, mayWrite) {
      const file = `${site}/handlers/${name}.js`;
      if ((await files.kind(file)) !== "file") throw new DocNotFoundError(`there's no handler ${name}`);
      return runHandler(`${root}/${site}`, `${root}/${file}`, request, {
        read: (path) => files.readText(path),
        write: async (path, text) => {
          await mayWrite?.(path);
          await files.writeText(path, text);
        },
        list: (dir) => files.listFiles(dir),
        send,
      });
    },
    command: (name, input) => commands.start(name, input),
    latestRun: async (name) => commands.latest(name),
  };
}
