import { type Dirent, existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import {
  generated,
  HOOK_CONFIG,
  HOOK_MANIFEST,
  MACHINE_RULE,
  notShared,
  SECRET_NAMED,
  SHARED_LIMITS,
  type SharedFile,
  type SharedResult,
} from "@meatspace/shared";

/** Whether a skill folder has what makes it a hook. */
export const isHookFolder = (folder: string) =>
  [HOOK_MANIFEST, HOOK_CONFIG].every((file) => existsSync(join(folder, file)));

/**
 * What every machine is to have of the Claude folder, what's left here, and, of that, the files held for their name
 * only, which the user can have copied anyway. Of those only the one asked for comes with its content, so what's held
 * takes no room.
 */
export type SharedFiles = { files: SharedFile[]; left: SharedResult["left"]; held: Held[] };

/** A file held for its name. */
export type Held = { path: string; file?: SharedFile };

/** Whether the user has a file whose name may be a secret's copied anyway, as it is in `data`. */
export type Allowed = (path: string, data: Buffer) => boolean;

/** A link is one too many names for one file: what's at the other may be anything. */
const LINKED = "it's a link, and its name may be a secret's";

/**
 * CLAUDE.md, the rules, the skills and hooks, the roles, the output styles and the workflows, as they are now in a
 * folder laid out as Claude's. A link is followed only as far as it stays in that
 * folder, so nothing from elsewhere goes to another machine. A file whose name may be a secret's is left unless
 * `allowed` says otherwise, and never through a link. `wanted`: the held file to give the content of.
 */
export function sharedFiles(claudeDir: string, allowed?: Allowed, wanted?: string): SharedFiles {
  const files: SharedFile[] = [];
  const held: Held[] = [];
  const left: SharedFiles["left"] = [];
  let total = 0;
  let root: string;
  try {
    root = realpathSync(claudeDir);
  } catch (e) {
    // One that can't be read isn't an empty one, which would take every file off the machines.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return { files, left, held };
  }

  /** The real path of `path`, if it's in the Claude folder and what it leads to could be shared under its own name. */
  const inside = (path: string) => {
    const real = realpathSync(join(root, path));
    const to = relative(root, real);
    if (!to || to === ".." || to.startsWith(`..${sep}`) || isAbsolute(to)) return undefined;
    return { real, to: to.split(sep).join("/") };
  };

  /** The skill folders that are hooks. */
  const hooks = new Set<string>();

  const add = (path: string) => {
    const why = notShared(path, hooks);
    const secret = why === SECRET_NAMED;
    // Its own file and Codex's are simply not of the set; the rest is said.
    if (why && !secret) {
      if (path !== MACHINE_RULE && !path.startsWith("skills/synced/")) left.push({ path, why });
      return;
    }
    const found = inside(path);
    if (secret && (found?.to !== path || statSync(found.real).nlink > 1)) return void left.push({ path, why: LINKED });
    if (!found || (found.to !== path && notShared(found.to, hooks)))
      return void left.push({ path, why: "it links to somewhere that isn't shared" });
    const stat = statSync(found.real);
    if (!stat.isFile()) return;
    if (
      stat.size > SHARED_LIMITS.file ||
      total + stat.size > SHARED_LIMITS.total ||
      files.length >= SHARED_LIMITS.files
    )
      return void left.push({ path, why: "it's too big, or there's too much" });
    // Read once: what's judged by its content is what's sent.
    const data = readFileSync(found.real);
    const file = { path, data: data.toString("base64"), ...(stat.mode & 0o100 && { executable: true }) };
    if (secret && !allowed?.(path, data)) {
      held.push({ path, ...(path === wanted && { file }) });
      return void left.push({ path, why: SECRET_NAMED });
    }
    total += stat.size;
    files.push(file);
  };

  /** Everything under `path`, a folder; `seen` are the real folders above, so a link can't go round. */
  const walk = (path: string, seen: Set<string>, depth: number) => {
    let entries: Dirent[];
    let real: string;
    try {
      real = realpathSync(join(root, path));
      entries = readdirSync(real, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") left.push({ path, why: "it can't be read" });
      return;
    }
    if (depth > SHARED_LIMITS.depth || seen.has(real)) return;
    seen.add(real);
    // Before what's in it: which rules its files go by.
    if (/^skills\/[^/]+$/.test(path) && isHookFolder(join(root, path))) {
      hooks.add(path);
      add(`${path}/${HOOK_MANIFEST}`);
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const child = `${path}/${entry.name}`;
      if (entry.name.startsWith(".") || entry.name === "node_modules" || child === "skills/synced" || generated(child))
        continue;
      try {
        const target = entry.isSymbolicLink() ? inside(child) : undefined;
        if (entry.isSymbolicLink() && !target) left.push({ path: child, why: "it links outside the Claude folder" });
        else if (statSync(join(root, child)).isDirectory()) walk(child, seen, depth + 1);
        else add(child);
      } catch {
        left.push({ path: child, why: "it can't be read" });
      }
    }
    seen.delete(real);
  };

  try {
    add("CLAUDE.md");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") left.push({ path: "CLAUDE.md", why: "it can't be read" });
  }
  walk("rules", new Set(), 1);
  walk("skills", new Set(), 1);
  walk("agents", new Set(), 1);
  walk("output-styles", new Set(), 1);
  walk("workflows", new Set(), 1);
  return { files, left, held };
}
