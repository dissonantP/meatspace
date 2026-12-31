import type { SitesThere } from "../machines/sites-api";
import { validToken } from "../site/address";
import { keyedSite } from "../site/keyed";
import { siteRunner } from "../site/runner";
import type { ServedSite } from "../site/serve";
import { SiteStorage } from "./site-storage";
import { workHere } from "./work";

/** What this machine's web server serves: `there`, once the server has said it, and only in the allowed `folders`. */
export type Served = {
  /** The config folder of a Meatspace installed on this machine, which no Site is served from (see work.ts). */
  installed?: string;
  there?: SitesThere | undefined;
  folders: readonly string[];
  attachments: string;
  /** Where what the Sites' pages keep in the browser is saved. */
  storage: string;
};

/**
 * A site here, with what runs for it. A handler works on the space's files as the server could: the server may have
 * written the handler itself. A command is only what the machine's own commands.json lists.
 */
export function siteHere({ folders, attachments, installed }: Served, root: string, site: string): ServedSite {
  const { files, allowed } = workHere(folders, attachments, undefined, () => installed);
  return { files: files(root), site, runner: siteRunner(files(root), allowed(root), site) };
}

/**
 * This machine's Sites as they're served, at /<space id>/<token>/…: only to who has the token (../site/address.ts),
 * whatever a web server in front of this checks. `send` keeps a handler's message for its space's agent.
 */
export const siteApp = (served: () => Served, send: (space: string, text: string) => Promise<unknown>) => {
  const storage = new SiteStorage(() => served().storage);
  return keyedSite("/:id/:token", (c) => {
    const { id = "", token = "" } = c.req.param() as Record<string, string>;
    const now = served();
    const known = now.there?.sites.find(({ space }) => space === id);
    if (!now.there || !known || !validToken(now.there.key, id, token)) return undefined;
    return {
      space: id,
      base: `/${id}/${token}/`,
      storage,
      site: () => siteHere(now, known.root, known.site),
      send: (text) => send(id, text),
    };
  });
};
