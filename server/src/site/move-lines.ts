import { isMeatspaceHost } from "../agents/off-machine";
import type { SpaceFiles } from "../spaces/space-files";

// What a space's Site can do on Meatspace's own machine and not on another, whose pages have an origin of their own
// (address.ts): for the move dialog (../spaces/machine-move.ts) to say, told from what its pages and scripts name.

const CODE = /\.(?:html?|m?js)$/i;
/** As much of a Site as is looked at. */
const MOST_FILES = 500;
const MOST_CHARS = 10_000_000;

/** A path of Meatspace's own, where an address starts. */
const ofMeatspace = (path: string) => new RegExp(`["'\`(=]\\s*/${path}/`);
const API = ofMeatspace("api");
const LINK = ofMeatspace("(?:s|site)");
const PERMALINK = ofMeatspace("site");
/** What a page can keep things in that it's refused there (../client/page-storage.ts stands in for the rest). */
const REFUSED = /\bindexedDB\b|\bcaches\.open\b|\bdocument\.cookie\b/;

/** The text of the pages and scripts in `folder`, and of its list of commands. */
async function codeIn(files: SpaceFiles, folder: string) {
  const texts: string[] = [];
  let commands = false;
  const folders = [folder];
  let chars = 0;
  for (let dir = folders.pop(), seen = 0; dir !== undefined && seen < MOST_FILES; dir = folders.pop(), seen++) {
    for (const entry of await files.listFiles(dir).catch(() => [])) {
      const path = `${dir}/${entry.name}`;
      if (entry.folder) {
        if (entry.name !== "node_modules" && !entry.name.startsWith(".")) folders.push(path);
        continue;
      }
      if (path === `${folder}/commands.json`) commands = true;
      if (!CODE.test(entry.name) || texts.length >= MOST_FILES || chars >= MOST_CHARS) continue;
      const text = await files.readText(path).catch(() => "");
      chars += text.length;
      texts.push(text);
    }
  }
  return { texts, commands };
}

/** What to say of the Site in `folder` of a space that moves to the machine `host`, a sentence or two each. */
export async function siteMoveLines(files: SpaceFiles, folder: string, host: string): Promise<string[]> {
  const { texts, commands } = await codeIn(files, folder);
  const runs = commands ? [`This Site's commands only work if the programs they use are on ${host}.`] : [];
  // On Meatspace's own machine a Site can do all of the rest, wherever it comes from.
  if (isMeatspaceHost(host)) return runs;
  const has = (pattern: RegExp) => texts.some((t) => pattern.test(t));
  // Meatspace's chat in a frame: `/s/<space>?embed=1`, however the address is put together.
  const chat = texts.some((t) => t.includes("embed=1") && t.includes("/s/"));
  const lines: string[] = [];
  if (chat)
    lines.push(
      "This Site has a Meatspace chat window built in. That window won't work there. Buttons and text boxes that message the agent still will.",
    );
  if (has(API)) lines.push("Parts of this Site that use Meatspace's own data won't work there.");
  if (has(chat ? PERMALINK : LINK))
    lines.push("Some links on this Site point into Meatspace itself. Those links won't work there.");
  if (has(REFUSED)) lines.push("Parts of this Site save things in a way that won't work there.");
  return [...lines, ...runs];
}
