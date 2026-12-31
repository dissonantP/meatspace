import { existsSync } from "node:fs";
import type { Space } from "@meatspace/shared";
import { hostOf } from "../agents/off-machine";
import { FolderError } from "../agents/registry";
import type { SiteThere } from "../machines/sites-api";
import { DocExistsError, DocNotFoundError, type FileKind } from "../spaces/docs";
import { NotTextError } from "../spaces/files";
import type { SpaceFolders } from "../spaces/folders";
import type { SpaceFiles } from "../spaces/space-files";
import { BadSpaceChangeError, type SpaceStore } from "../spaces/store";
import { COMMANDS_FILE, namedByCommands } from "./commands";
import { type SiteRunner, siteRunner } from "./runner";

/** The folder a new site goes in when nothing else is chosen, and the one a space that already has it shows. */
const DEFAULT_SITE_FOLDER = "site";

/** A space's Site folder, or (not `set`) where one would be taken for its Site. */
export type SiteFolder = { space: string; root: string | undefined; folder: string; set: boolean };

/** What's around a space's folder on its machine, for what a link may not write there (../linked/not-written.ts). */
export type Around = {
  root: string | undefined;
  /** The machine is Meatspace's, so symlinks can be followed. */
  local: boolean;
  /** Every Site folder on that machine: space folders are often inside each other. */
  sites: SiteFolder[];
  /** Whether something is at that place on this machine, or may be on another. */
  there: (path: string) => boolean;
  /** What's at a path in the space's folder. */
  kind: (path: string) => Promise<FileKind | undefined>;
  /** What the Sites' commands name to run, each from its space's folder. */
  runs: () => Promise<{ space: string; root: string | undefined; path: string }[]>;
};

/**
 * Spaces' sites. A space has one once its site folder is set: a folder in its own folder, which
 * Create site makes, with a first page if it has none (a folder already there is used as it is). Paths are walked
 * one folder at a time and never through a symlink, so a site is always inside its space's folder. A site's code runs
 * on its space's machine, so a machine reached over SSH, where nothing could run it, has none.
 */
export class Sites {
  constructor(
    private readonly spaces: SpaceStore,
    private readonly folders: SpaceFolders,
  ) {}

  /**
   * The space's files, its site folder in them, and what runs for it if it's on this machine; a DocNotFoundError if it
   * has no site.
   */
  find(id: string): { files: SpaceFiles; site: string; runner?: SiteRunner; host: string } {
    const { settings } = this.spaces.get(id);
    const { siteFolder: site } = settings;
    const host = hostOf(settings);
    const root = site && this.folders.pathOf(id);
    const files = root && this.folders.files(id);
    const where = files && this.folders.servesSite(id);
    if (!site || !root || !files || !where) throw new DocNotFoundError("the space has no site");
    return { files, site, host, ...(where === "here" && { runner: siteRunner(files, root, site) }) };
  }

  /**
   * Every site on `host`, as its client is told of them: the space, its folder there and the site folder in it. Not one
   * whose folder that machine doesn't allow any more.
   */
  on(host: string): SiteThere[] {
    return this.spaces.list().flatMap(({ id, settings: { host: on, siteFolder: site } }) => {
      if (on !== host || !site || this.spaces.held(id)) return [];
      try {
        const root = this.folders.pathOf(id);
        return root ? [{ space: id, root, site }] : [];
      } catch (e) {
        if (e instanceof FolderError) return [];
        throw e;
      }
    });
  }

  around(id: string): Around {
    const host = hostOf(this.spaces.get(id).settings);
    const local = !this.folders.onAnotherHost(id);
    const sites = this.spaces.list().flatMap((space): SiteFolder[] => {
      if (hostOf(space.settings) !== host) return [];
      const set = space.settings.siteFolder;
      const folder = set ?? (this.canHave(space.id) ? DEFAULT_SITE_FOLDER : undefined);
      if (!folder) return [];
      try {
        return [{ space: space.id, root: this.folders.pathOf(space.id), folder, set: set !== undefined }];
      } catch (e) {
        // A folder that isn't there, or isn't allowed any more, is still where its Site would be: something else
        // moved there would be it.
        if (e instanceof FolderError)
          return [{ space: space.id, root: space.settings.folder?.path, folder, set: set !== undefined }];
        throw e;
      }
    });
    return {
      root: this.folders.pathOf(id),
      local,
      sites,
      there: (path) => !local || existsSync(path),
      kind: async (path) => this.folders.files(id)?.kind(path),
      runs: async () => {
        const named = await Promise.all(
          sites.map(async ({ space, root, folder }) => {
            const text = await this.commandsOf(space, folder);
            return namedByCommands(text).map((path) => ({ space, root, path }));
          }),
        );
        return named.flat();
      },
    };
  }

  /** The text of the commands.json in that folder of the space, empty if there's none to read. */
  private async commandsOf(space: string, folder: string): Promise<string> {
    try {
      return (await this.folders.files(space)?.readText(`${folder}/${COMMANDS_FILE}`)) ?? "";
    } catch (e) {
      // No folder or no file: nothing it names can run.
      if (e instanceof FolderError || e instanceof DocNotFoundError || e instanceof NotTextError) return "";
      throw e;
    }
  }

  /** Makes `folder` the space's site: made in the space's folder if it isn't there, with an index.html if it has none; what's there is kept. */
  async create(id: string, folder: string): Promise<Space> {
    const space = this.spaces.get(id);
    await this.folders.wake(id);
    const files = this.folders.ensureFiles(id);
    if (!this.canHave(id)) throw new BadSpaceChangeError("sites need the Meatspace client on the space's machine");
    const kind = await files.kind(folder);
    if (kind === "file") throw new DocExistsError(`${folder} is a file, not a folder`);
    if (!kind) await files.makeFolder(folder);
    if (!(await files.kind(`${folder}/index.html`)))
      await files.writeText(`${folder}/index.html`, firstPage(space.name));
    return this.spaces.change(id, { settings: { siteFolder: folder } });
  }

  /** Makes the default site folder the space's site if it's already there with an index.html; the space, or undefined if not. */
  async adopt(id: string): Promise<Space | undefined> {
    const space = this.spaces.get(id);
    // Only a look at the machine, which doesn't wake it.
    if (space.settings.siteFolder || !this.canHave(id) || this.folders.asleep(id)) return undefined;
    const kind = await this.folders.files(id)?.kind(`${DEFAULT_SITE_FOLDER}/index.html`);
    return kind === "file" ? this.spaces.change(id, { settings: { siteFolder: DEFAULT_SITE_FOLDER } }) : undefined;
  }

  /** Whether something on the space's machine can serve a site and run its code. */
  private canHave(id: string): boolean {
    return this.folders.servesSite(id) !== undefined;
  }
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] as string);

/** A new site's page: just the space's name, for its agent to build on. */
const firstPage = (name: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(name)}</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { max-width: 40rem; margin: 2rem auto; padding: 0 1rem; }
</style>
</head>
<body>
<h1>${escapeHtml(name)}</h1>
</body>
</html>
`;
