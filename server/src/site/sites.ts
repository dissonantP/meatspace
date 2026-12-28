import type { Space } from "@meatspace/shared";
import { hostOf } from "../agents/off-machine";
import { FolderError } from "../agents/registry";
import type { SiteThere } from "../machines/sites-api";
import { DocExistsError, DocNotFoundError } from "../spaces/docs";
import type { SpaceFolders } from "../spaces/folders";
import type { SpaceFiles } from "../spaces/space-files";
import { BadSpaceChangeError, type SpaceStore } from "../spaces/store";
import { type SiteRunner, siteRunner } from "./runner";

/** The folder a new site goes in when nothing else is chosen, and the one a space that already has it shows. */
const DEFAULT_SITE_FOLDER = "site";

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
      if (on !== host || !site) return [];
      try {
        const root = this.folders.pathOf(id);
        return root ? [{ space: id, root, site }] : [];
      } catch (e) {
        if (e instanceof FolderError) return [];
        throw e;
      }
    });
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
