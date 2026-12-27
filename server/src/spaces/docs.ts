import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  ABSENT_VERSION,
  type DocFile,
  type DocFolderContents,
  DocName,
  type DocTree,
  isDocName,
} from "@meatspace/shared";
import { FolderError } from "../agents/registry";
import { isPrivatePath } from "../claude-accounts/paths";
import { versionOf } from "../version";

export class DocNotFoundError extends Error {}
export class DocExistsError extends Error {}
/** The version sent isn't the doc's current one: it changed since it was loaded. */
export class StaleDocError extends Error {}

/**
 * A space's docs: the markdown files in its folder (`root`), named by their path without `.md`, and
 * the folders that hold them. Every path is walked one folder at a time and never through a symlink,
 * so nothing outside `root` is read, made, moved or deleted.
 */

/** What's at a path in a space's folder, never looked at through a symlink (which is "other"). */
export type FileKind = "folder" | "file" | "other";

/** The entries of the folder at `folder` in a space's folder ("" for the folder itself). */
export type Lister = (folder: string) => { name: string; kind: FileKind }[];

/** The Lister for a space's folder `root` on this machine; a folder it may not read lists nothing. */
export const localLister =
  (root: string): Lister =>
  (folder) => {
    try {
      return readdirSync(join(root, folder), { withFileTypes: true }).map((e) => ({
        name: e.name,
        kind: e.isDirectory() ? "folder" : e.isFile() ? "file" : "other",
      }));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EACCES") return [];
      throw e;
    }
  };

/** Like `docTree`, but without blocking the server while it reads a big folder. */
export async function docTreeAsync(root: string): Promise<DocTree> {
  const tree: DocTree = { docs: [], folders: [] };
  const list = async (folder: string) => {
    try {
      return (await readdir(join(root, folder), { withFileTypes: true })).map((e) => ({
        name: e.name,
        kind: (e.isDirectory() ? "folder" : e.isFile() ? "file" : "other") as FileKind,
      }));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EACCES") return [];
      throw e;
    }
  };
  const collectAsync = async (folder: string): Promise<boolean> => {
    let found = false;
    for (const e of await list(folder)) {
      if (e.name.startsWith(".")) continue;
      const name = folder ? `${folder}/${e.name}` : e.name;
      if (e.kind === "folder") {
        if (e.name === "node_modules" || !isDocName(name)) continue;
        if ((await collectAsync(name)) || (await list(name)).length === 0) {
          tree.folders.push(name);
          found = true;
        }
      } else if (e.kind === "file" && e.name.endsWith(".md") && isDocName(name.slice(0, -3))) {
        tree.docs.push(name.slice(0, -3));
        found = true;
      }
    }
    return found;
  };
  await collectAsync("");
  const byName = (a: string, b: string) => a.localeCompare(b);
  return { docs: tree.docs.sort(byName), folders: tree.folders.sort(byName) };
}

/** The docs and the folders the docs tree shows (see DocTree), each in name order. */
export function docTree(root: string): DocTree {
  return treeOf(localLister(root));
}

/** The docs tree of the folder `folder` (by its path, "" for the top) that `list` lists. */
export function treeOf(list: Lister, folder = ""): DocTree {
  const tree: DocTree = { docs: [], folders: [] };
  collect(list, folder, tree);
  const byName = (a: string, b: string) => a.localeCompare(b);
  return { docs: tree.docs.sort(byName), folders: tree.folders.sort(byName) };
}

/**
 * Adds the docs under `folder` to `tree`, and each folder with docs under it or nothing in it at all,
 * skipping hidden folders and installed packages (`node_modules`). Whether it added anything.
 */
function collect(list: Lister, folder: string, tree: DocTree): boolean {
  let found = false;
  for (const e of list(folder)) {
    if (e.name.startsWith(".")) continue;
    const name = folder ? `${folder}/${e.name}` : e.name;
    if (e.kind === "folder") {
      if (e.name === "node_modules" || !isDocName(name)) continue;
      if (collect(list, name, tree) || list(name).length === 0) {
        tree.folders.push(name);
        found = true;
      }
    } else if (e.kind === "file" && e.name.endsWith(".md") && isDocName(name.slice(0, -3))) {
      tree.docs.push(name.slice(0, -3));
      found = true;
    }
  }
  return found;
}

/** A doc read with `follow` may be a symlink that is the file itself (read-only; see files.ts readableAt). */
export function readDoc(root: string, name: string, follow = false): DocFile {
  const file = docFile(root, name, false);
  const text = readText(follow ? followed(file) : file, name);
  if (text === undefined) throw new DocNotFoundError(`there's no doc ${name}`);
  return { name, text, version: versionOf(text) };
}

/**
 * Writes the doc `name`, made with any folders above it. With a `version` (ABSENT_VERSION for a new
 * doc), only over that version of it.
 */
export function writeDoc(root: string, name: string, text: string, version?: string): DocFile {
  const file = followed(docFile(root, name, true)); // a symlink that is the file itself is written through, in place
  if (version !== undefined) checkVersion(name, readText(file, name), version);
  const fd = openRegular(file, name, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC);
  try {
    writeFileSync(fd, text);
  } finally {
    closeSync(fd);
  }
  return { name, text, version: versionOf(text) };
}

/** Fails (StaleDocError) unless what `read` reads of `name` (nothing if it isn't there) is at `version`. */
export async function checkVersionOf(name: string, read: () => Promise<string>, version: string) {
  const current = await read().catch((e) => {
    if (e instanceof DocNotFoundError) return undefined;
    throw e;
  });
  checkVersion(name, current, version);
}

/** Fails (StaleDocError) unless the doc `name`, now `current` (undefined if it's not there), is at `version`. */
export function checkVersion(name: string, current: string | undefined, version: string) {
  if ((current === undefined ? ABSENT_VERSION : versionOf(current)) !== version)
    throw new StaleDocError(
      current === undefined ? `${name} isn't there any more` : `${name} has changed since it was loaded`,
    );
}

/** Fails unless the docs folder `from` can be moved to `to`: not into itself. */
export function checkFolderMove(from: string, to: string) {
  if (to.startsWith(`${from}/`)) throw new FolderError(`${from} can't go inside itself`);
}

export function makeDocFolder(root: string, name: string) {
  const parts = DocName.parse(name).split("/");
  const last = parts.pop() as string;
  try {
    mkdirSync(join(walk(root, parts, name, true), last));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new DocExistsError(taken(name));
    throw e;
  }
}

/** Renames or moves the doc `from` to `to`, made with any folders above it; `to` mustn't be taken. */
export function moveDoc(root: string, from: string, to: string) {
  const source = docFile(root, from, false);
  if (!lstatSync(source, { throwIfNoEntry: false })?.isFile()) throw new DocNotFoundError(`there's no doc ${from}`);
  if (from !== to) moveTo(source, docFile(root, to, true), to);
}

/** Renames or moves the docs folder `from`, with everything in it, to `to`; not into itself. */
export function moveDocFolder(root: string, from: string, to: string) {
  const source = docFolder(root, from);
  if (from === to) return;
  checkFolderMove(from, to);
  const parts = to.split("/");
  const last = parts.pop() as string;
  moveTo(source, join(walk(root, parts, to, true), last), to);
}

export function removeDoc(root: string, name: string) {
  const file = docFile(root, name, false);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new DocNotFoundError(`there's no doc ${name}`);
  unlinkSync(file);
}

/** Deletes the docs folder with everything in it; a symlink inside goes, not what it points to. */
export function removeDocFolder(root: string, name: string) {
  rmSync(docFolder(root, name), { recursive: true });
}

export function docFolderContents(root: string, name: string): DocFolderContents {
  const folder = docFolder(root, name);
  return { docs: treeOf(localLister(root), name).docs.length, files: countFiles(folder) };
}

/** The file `name.md` would be, its folders walked (and with `make`, made). */
function docFile(root: string, name: string, make: boolean) {
  const parts = DocName.parse(name).split("/");
  const file = `${parts.pop()}.md`;
  return join(walk(root, parts, name, make), file);
}

/**
 * The docs folder `name`, which must be there as a real folder the docs tree shows: one with docs in
 * it or nothing at all, so a repo's other folders (`src`, `node_modules`) can't be moved or deleted as docs.
 */
function docFolder(root: string, name: string) {
  const folder = walk(root, DocName.parse(name).split("/"), name, false);
  const isDocsFolder =
    !name.split("/").includes("node_modules") &&
    (readdirSync(folder).length === 0 || collect(localLister(root), name, { docs: [], folders: [] }));
  if (!isDocsFolder) throw new DocNotFoundError(`${name} isn't a docs folder`);
  return folder;
}

/**
 * `root` and then each of `parts` below it, each a real folder (never a symlink); with `make`, the
 * missing ones are made. A missing one otherwise is a DocNotFoundError.
 */
export function walk(root: string, parts: string[], name: string, make: boolean) {
  let dir = root;
  for (const part of parts) {
    dir = join(dir, part);
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (!stat && !make) throw new DocNotFoundError(`there's no ${name}`);
    if (!stat) mkdirSync(dir);
    else if (!stat.isDirectory()) throw new FolderError(`${name} leads through something that isn't a folder`);
    if (isPrivatePath(dir)) throw new FolderError(`${name} is where logins are kept, which isn't opened`);
  }
  return dir;
}

/** What's said when `name` is taken: its last part, and the folder it's in. */
export function taken(name: string) {
  const at = name.lastIndexOf("/");
  return at < 0 ? `${name} is already there` : `${name.slice(at + 1)} is already in ${name.slice(0, at)}`;
}

/** Moves `source` to `target`, which mustn't be there; `name` is the new name, for errors. */
function moveTo(source: string, target: string, name: string) {
  if (lstatSync(target, { throwIfNoEntry: false })) throw new DocExistsError(taken(name));
  renameSync(source, target);
}

/** The text of the plain file `file`, or undefined if there's none; refused if it's a symlink, a folder or a FIFO. */
function readText(file: string, name: string) {
  let fd: number;
  try {
    fd = openRegular(file, name, constants.O_RDONLY);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** Where the symlink `file` leads (a file anywhere); `file` itself if it isn't a link or leads nowhere. */
export function followed(file: string) {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

/** Opens `file` with `flags`, never through a symlink and only if it's a plain file (a FIFO would hang). */
export function openRegular(file: string, name: string, flags: number) {
  if (isPrivatePath(file)) throw new FolderError(`${name} holds a login, which isn't opened`);
  let fd: number;
  try {
    fd = openSync(file, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ELOOP" || code === "ENXIO" || code === "EISDIR") throw new FolderError(`${name} isn't a plain file`);
    throw e;
  }
  if (fstatSync(fd).isFile()) return fd;
  closeSync(fd);
  throw new FolderError(`${name} isn't a plain file`);
}

/** How many files (anything but a folder) are in `folder`, at any depth, hidden ones too. */
function countFiles(folder: string): number {
  return readdirSync(folder, { withFileTypes: true }).reduce(
    (n, e) => n + (e.isDirectory() ? countFiles(join(folder, e.name)) : 1),
    0,
  );
}
