import type { Space } from "@meatspace/shared";
import { isRemote } from "../agents/off-machine";
import { DocExistsError, DocNotFoundError } from "../spaces/docs";
import type { SpaceFolders } from "../spaces/folders";
import type { SpaceFiles } from "../spaces/space-files";
import { BadSpaceChangeError, type SpaceStore } from "../spaces/store";

/** The folder a new site goes in when nothing else is chosen, and the one a space that already has it shows. */
const DEFAULT_SITE_FOLDER = "site";
const OFF = "sites are off for spaces on other machines";

/**
 * Spaces' sites. A space has one once its site folder is set: a folder in its own folder, which
 * Create site makes, with a first page if it has none (a folder already there is used as it is). Paths are walked
 * one folder at a time and never through a symlink, so a site is always inside its space's folder,
 * Only spaces on this machine have sites: a site's pages run in the user's browser and its handlers here, so one on
 * another host would let that host act on this one. A site set up before a space moved away is refused as it's used.
 */
export class Sites {
  constructor(
    private readonly spaces: SpaceStore,
    private readonly folders: SpaceFolders,
  ) {}

  /** The space's files and its site folder in them; a DocNotFoundError if it has no site. */
  find(id: string): { files: SpaceFiles; site: string } {
    const { siteFolder, host } = this.spaces.get(id).settings;
    if (isRemote({ host })) throw new DocNotFoundError(OFF);
    const files = siteFolder && this.folders.files(id);
    if (!siteFolder || !files) throw new DocNotFoundError("the space has no site");
    return { files, site: siteFolder };
  }

  /** Makes `folder` the space's site: made in the space's folder if it isn't there, with an index.html if it has none; what's there is kept. */
  async create(id: string, folder: string): Promise<Space> {
    const space = this.spaces.get(id);
    if (isRemote(space.settings)) throw new BadSpaceChangeError(OFF);
    const files = this.folders.ensureFiles(id);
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
    if (space.settings.siteFolder || isRemote(space.settings)) return undefined;
    const kind = await this.folders.files(id)?.kind(`${DEFAULT_SITE_FOLDER}/index.html`);
    return kind === "file" ? this.spaces.change(id, { settings: { siteFolder: DEFAULT_SITE_FOLDER } }) : undefined;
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
