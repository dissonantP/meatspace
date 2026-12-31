import { join, resolve } from "node:path";
import { IGNORED_IN_NAMES } from "@meatspace/shared";
import { notSettings, realOf } from "../client/work";
import type { Around, SiteFolder, Sites } from "../site/sites";
import { LinkedError, type Links } from "./links";

// What a link doesn't write, whatever it's given: what has programs run without anyone being asked, and what's in a
// Site's folder, whose pages and handlers run (docs/SECURITY.md, "Sites over a link").

const RUN_BY_A_SITE =
  "A Site's command runs that, or something in it, so it isn't changed over a link: ask the agent there.";
const IN_A_SITE = "That's a Site's folder, or one holding it, which isn't changed over a link: ask the agent there.";
/** In a Site's own folder, a handler run for a link writes data: nothing that runs, here or in a browser. */
const RUNS =
  /(^|\/)(handlers|node_modules)(\/|$)|(^|\/)package\.json$|\.([a-z]?html?|xht|svg|xml|xslt?|[cm]?[jt]sx?|wasm|node)$/;

// As a file system that ignores case or some characters would read it.
const folded = (path: string) => path.replace(IGNORED_IN_NAMES, "").normalize("NFC").toLowerCase();

/** `at` is `folder` or in it. */
const inside = (at: string, folder: string) => at === folder || at.startsWith(`${folder}/`);

/** Where `path` in the folder `root` is: as it's said, and on this machine also with its symlinks followed. */
function places(root: string, path: string, local: boolean) {
  const at = resolve(root, path);
  return (local ? [at, realOf(at)] : [at]).map(folded);
}

/** The space's folder; one it has none of yet is a place of its own, so that what's in it is still told apart. */
const rootOf = ({ space, root }: Pick<SiteFolder, "space" | "root">) => root ?? `/no-folder-yet/${space}`;

/** Refuses a path in a settings folder of git or an agent CLI, or a Site's commands. */
function notSetting(path: string, root: string | undefined) {
  try {
    notSettings(path);
    // Where it really is: the folder itself may be in a settings folder, and a symlink may lead into one.
    for (const at of root === undefined ? [] : [join(root, path), join(root, `${path}.md`)]) {
      notSettings(at);
      notSettings(realOf(at));
    }
  } catch (e) {
    throw new LinkedError((e as Error).message, 403);
  }
}

/** Refuses `at` if a Site's command names it, or something in it, to run. */
async function notRun(around: Around, at: string[], local: boolean) {
  for (const run of await around.runs()) {
    const named = places(rootOf(run), run.path, local);
    if (at.some((path) => named.some((file) => inside(file, path)))) throw new LinkedError(RUN_BY_A_SITE, 403);
  }
}

/**
 * Refuses a change over a link, by a call of the API, to settings or a Site's folder: writing in one, and moving or
 * deleting it or a folder that holds it. `pathname` is the call's, under /api/spaces/<space>/.
 */
export async function linkMayChange(
  around: Around,
  space: string,
  method: string,
  pathname: string,
  params: Record<string, string>,
  body: unknown,
): Promise<void> {
  const { name, from, to } = (body ?? {}) as Record<string, unknown>;
  let named: string | undefined;
  try {
    // Only what's in the URL is encoded.
    named = params.name === undefined ? undefined : decodeURIComponent(params.name);
  } catch {
    throw new LinkedError("that path can't be read", 403);
  }
  const said = [named, name, from, to].filter((path) => typeof path === "string");
  const root = around.local ? around.root : undefined;
  for (const path of said) notSetting(path, root);
  // No route takes a path from the top, and the places below would read one as outside every Site.
  if (said.some((path) => path.trim().startsWith("/"))) throw new LinkedError("that path can't be read", 403);
  const kind = pathname.split("/")[4] ?? "";
  // As the route reads it: a doc's name is trimmed, and is its file without the `.md`.
  const targets =
    kind === "text" ? said : said.map((path) => path.trim() + (/^(move-)?docs?$/.test(kind) ? ".md" : ""));
  const placed = (path: string) => places(rootOf({ space, root: around.root }), path, around.local);
  const at = targets.flatMap(placed);
  // Where a move puts something: a folder moved there brings what's in it.
  const moved = kind.startsWith("move-") ? placed(String(to).trim() + (kind === "move-doc" ? ".md" : "")) : [];
  for (const site of around.sites) {
    const folders = places(rootOf(site), site.folder, around.local);
    // A folder that would only be taken for a Site holds nothing to lose while it isn't there.
    const kept = site.set || around.there(join(rootOf(site), site.folder));
    const holds = (path: string) => kept && folders.some((folder) => inside(folder, path));
    // So whatever holds a place where a Site would be isn't moved to, there or not.
    const brings = moved.some((path) => folders.some((folder) => inside(folder, path)));
    if (brings || at.some((path) => folders.some((folder) => inside(path, folder)) || holds(path)))
      throw new LinkedError(IN_A_SITE, 403);
  }
  await notRun(around, at, around.local);
  // On another machine a symlink can't be followed from here, and a file is written through one.
  if (around.local || method !== "PUT" || !around.sites.length) return;
  for (const path of targets)
    if ((await around.kind(path)) === "other")
      throw new LinkedError("That's a symlink, which isn't written through over a link: ask the agent there.", 403);
}

/**
 * Refuses what a handler run for a link would write: settings, what runs in its own Site folder, what a Site's command
 * runs, and anything in another Site's.
 */
export async function handlerMayWrite(around: Around, space: string, path: string): Promise<void> {
  notSetting(path, around.root);
  const at = places(rootOf({ space, root: around.root }), path, true);
  const others: string[] = [];
  const own: string[] = [];
  for (const site of around.sites)
    (site.space === space ? own : others).push(...places(rootOf(site), site.folder, true));
  for (const file of at) {
    const folder = own.find((o) => inside(file, o));
    if (folder ? RUNS.test(file.slice(folder.length + 1) || file) : others.some((o) => inside(file, o)))
      throw new LinkedError("a handler run over a link doesn't write that: it's a Site's, not its data", 403);
  }
  await notRun(around, at, true);
}

/**
 * Which docs a link's move may rewrite wiki links in, with text its user chose: those of the spaces it's shown that it
 * could write itself.
 */
export const linkMayFor =
  (links: Pick<Links, "get" | "shows">, sites: Pick<Sites, "around">) =>
  (id: string) =>
  async (space: string, doc: string): Promise<boolean> => {
    const link = links.get(id);
    if (!link || !links.shows(link, space)) return false;
    try {
      await linkMayChange(sites.around(space), space, "PUT", `/api/spaces/${space}/docs`, {}, { name: doc });
      return true;
    } catch (e) {
      if (e instanceof LinkedError) return false;
      throw e;
    }
  };
