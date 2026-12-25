import { LOCAL_HOST, type Space } from "@meatspace/shared";
import { FolderError } from "../agents/registry";
import { DocExistsError, DocNotFoundError } from "../spaces/docs";
import type { SpaceFolders } from "../spaces/folders";
import type { SpaceFiles } from "../spaces/space-files";
import { BadSpaceChangeError, type SpaceStore } from "../spaces/store";
import type { SiteRunner } from "./runner";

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

  /** The space's files, its site folder in them and what runs for it; a DocNotFoundError if it has no site. */
  find(id: string): { files: SpaceFiles; site: string; runner: SiteRunner; host: string } {
    const { siteFolder, host = LOCAL_HOST } = this.spaces.get(id).settings;
    const files = siteFolder && this.folders.files(id);
    const runner = siteFolder && this.folders.siteRunner(id, siteFolder);
    if (!siteFolder || !files || !runner) throw new DocNotFoundError("the space has no site");
    return { files, site: siteFolder, runner, host };
  }

  /** Makes `folder` the space's site: made in the space's folder if it isn't there, with an index.html if it has none; what's there is kept. */
  async create(id: string, folder: string): Promise<Space> {
    const space = this.spaces.get(id);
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
    if (space.settings.siteFolder || !this.canHave(id)) return undefined;
    const kind = await this.folders.files(id)?.kind(`${DEFAULT_SITE_FOLDER}/index.html`);
    return kind === "file" ? this.spaces.change(id, { settings: { siteFolder: DEFAULT_SITE_FOLDER } }) : undefined;
  }

  /** Whether something on the space's machine can run a site's code. */
  private canHave(id: string): boolean {
    try {
      this.folders.siteRunner(id, DEFAULT_SITE_FOLDER);
      return true;
    } catch (e) {
      if (e instanceof FolderError) return false;
      throw e;
    }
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
