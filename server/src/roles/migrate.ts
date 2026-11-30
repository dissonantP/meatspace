import { constants, copyFileSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/**
 * Moves roles from Meatspace's old roles folder (`<config>/agents`) into the Claude agents folder.
 * A role is copied, then removed from the old folder, so it moves once. A Claude agent with the same
 * file name is never overwritten: that role stays in the old folder and is returned as a clash.
 */
export function migrateRoles(oldDir: string, dir: string): { moved: string[]; clashes: string[] } {
  let names: string[];
  try {
    names = readdirSync(oldDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".md") && !e.name.startsWith("."))
      .map((e) => e.name);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { moved: [], clashes: [] };
    throw e;
  }
  const moved: string[] = [];
  const clashes: string[] = [];
  if (names.length) mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of names) {
    try {
      copyFileSync(join(oldDir, name), join(dir, name), constants.COPYFILE_EXCL);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      clashes.push(name);
      continue;
    }
    unlinkSync(join(oldDir, name));
    moved.push(name);
  }
  return { moved, clashes };
}
