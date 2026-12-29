import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonFile } from "../json-file";

/**
 * One-off (task 520): with Claude Code's own system prompt, the background writer now and then answered with why it
 * couldn't write. Takes the stored ones out, once, so they're written again from the log. Delete this once every
 * Meatspace has run it.
 */

const CANT =
  /\bI(?: can['’]t| cannot| do(?: not|n['’]t) have| have no| am (?:not able|unable)|['’]m (?:not able|unable)| won['’]t| will not)\b/;
const ABOUT_WRITING = /\b(?:writ|summar|describ|briefing|log\b|file|tool|access)/i;

/** Whether a text, or a part of it under a `###` heading (summaries passed up together), is such an answer. */
export const refused = (text: unknown): boolean =>
  typeof text === "string" &&
  text.split(/^### .*$/m).some((part) => {
    const head = part.trim().slice(0, 300);
    const at = CANT.exec(head)?.index;
    return at !== undefined && at < 120 && ABOUT_WRITING.test(head);
  });

// biome-ignore lint/suspicious/noExplicitAny: files as they are, read by their stores after
type Json = Record<string, any>;

/**
 * `spacesAbove`: the space a session is in and those above it, whose summaries were combined from its;
 * `spacesOver`: those above a space.
 */
export function dropRefused(
  dataDir: string,
  spacesAbove: (sessionId: string) => string[],
  spacesOver: (spaceId: string) => string[],
) {
  const done = join(dataDir, "refused-texts-dropped");
  if (existsSync(done)) return;
  // Kept in the marker file: the match is on wording, and Daily goals' parts may be the user's own.
  const dropped: { file: string; key: string; was: unknown }[] = [];
  const drop = (file: string, holder: Json, key: string) => {
    dropped.push({ file, key, was: holder[key] });
    delete holder[key];
  };
  const edit = (name: string, change: (stored: Json) => void) => {
    const file = join(dataDir, name);
    if (!existsSync(file)) return;
    const stored = JSON.parse(readFileSync(file, "utf8"));
    const before = JSON.stringify(stored);
    change(stored);
    if (JSON.stringify(stored) !== before) writeJsonFile(file, stored);
  };
  edit("summaries.json", (units) => {
    const bad = Object.keys(units).filter((unit) => refused(units[unit].text));
    const above = bad.flatMap((unit) => (unit.startsWith("session:") ? spacesAbove(unit.slice(8)) : []));
    for (const unit of bad) drop("summaries.json", units, unit);
    // Versions go by the inputs' logs, not by their texts, so what was combined from a refusal goes too.
    const spaces = bad.flatMap((unit) => (unit.startsWith("space:") ? spacesOver(unit.slice(6)) : []));
    for (const id of [...above, ...spaces]) delete units[`space:${id}`];
  });
  edit("space-descriptions.json", (spaces) => {
    for (const [id, one] of Object.entries(spaces))
      if (refused(typeof one === "string" ? one : one.text)) drop("space-descriptions.json", spaces, id);
  });
  edit("space-summaries.json", (bookmarks) => {
    for (const bookmark of Object.values<Json>(bookmarks))
      if (refused(bookmark.last?.text)) drop("space-summaries.json", bookmark, "last");
  });
  // A roll-up's stretch keeps its facts; readers are soon past it.
  edit("rollups.json", (spaces) => {
    for (const rollup of Object.values<Json>(spaces))
      for (const chunk of rollup.chunks)
        if (refused(chunk.text)) {
          drop("rollups.json", chunk, "text");
          // So a reader is told there's none, rather than the stretch going missing.
          chunk.error = "it couldn't be written";
        }
  });
  // Daily goals writes a part that's missing again.
  edit("daily.json", (daily) => {
    for (const day of Object.values<Json>(daily.days))
      for (const part of ["you", "agents"]) if (refused(day[part])) drop("daily.json", day, part);
  });
  writeJsonFile(done, dropped);
  if (dropped.length) console.log(`dropped ${dropped.length} stored refusals to write a summary; kept in ${done}`);
}
