import {
  closeSync,
  constants,
  createReadStream,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { type FileEntry, InnerFolder, imageType } from "@meatspace/shared";
import { FolderError } from "../agents/registry";
import { DocExistsError, DocNotFoundError, type FileKind, followed, openRegular, walk } from "./docs";

// Any file or folder in a space's folder (`root`), hidden ones too, for Files › All and its plain
// viewer. Paths are walked one folder at a time and never through a symlink, like docs.

/** The entries of `dir` in the space's folder ("" for the folder itself), folders first. */
export function listFiles(root: string, dir: string): FileEntry[] {
  return readdirSync(walk(root, pathParts(dir), dir, false), { withFileTypes: true })
    .map((e) => ({ name: e.name, folder: e.isDirectory() }))
    .sort(foldersFirst);
}

/** The order folders' entries are listed in: folders first, each kind by name. */
export const foldersFirst = (a: FileEntry, b: FileEntry) =>
  Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name);

/** What's at `path` in the space's folder, if anything (nothing if a folder on the way isn't there). */
export function fileKind(root: string, path: string): FileKind | undefined {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(fileIn(root, path, false), { throwIfNoEntry: false });
  } catch (e) {
    if (e instanceof DocNotFoundError) return undefined;
    throw e;
  }
  return stat && (stat.isDirectory() ? "folder" : stat.isFile() ? "file" : "other");
}

/** Makes the folder `path` in the space's folder, and its folders; refused if something's there already. */
export function makeFolder(root: string, path: string) {
  try {
    mkdirSync(fileIn(root, path, true));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new DocExistsError(`${path} already exists`);
    throw e;
  }
}

/** The plain file at `path` in the space's folder: its size and a stream of its bytes. */
export function openFile(root: string, path: string, follow = false): { size: number; body: ReadableStream } {
  const fd = open(readableAt(root, path, follow), path);
  try {
    const { size } = fstatSync(fd);
    return { size, body: Readable.toWeb(createReadStream("", { fd })) as ReadableStream };
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}

/** The file at `path` isn't text: its bytes aren't UTF-8, or have a NUL in them. */
export class NotTextError extends Error {}

// A byte order mark is kept, so saving the text writes the file back as it was.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The file `path`'s `bytes` as text, or NotTextError. */
export function textOf(bytes: Uint8Array, path: string): string {
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    throw new NotTextError(`${path} isn't text`);
  }
  if (text.includes("\0")) throw new NotTextError(`${path} isn't text`);
  return text;
}

/** The text of the plain file at `path` in the space's folder (NotTextError if it isn't text); `follow` as for openFile. */
export function readTextFile(root: string, path: string, follow = false): string {
  const fd = open(readableAt(root, path, follow), path);
  try {
    return textOf(readFileSync(fd), path);
  } finally {
    closeSync(fd);
  }
}

/**
 * Writes `text` to the plain file at `path` in the space's folder, making it and its folders if they aren't there.
 * A symlink that is the file itself is written through, in place (never replaced), so it stays a link.
 */
export function writeTextFile(root: string, path: string, text: string) {
  const fd = openRegular(followed(fileIn(root, path, true)), path, constants.O_WRONLY | constants.O_CREAT);
  try {
    ftruncateSync(fd);
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/**
 * Where the file or folder at `path` in the space's folder is: the folders on the way walked (with
 * `make`, made), its own name not yet looked at.
 */
export function fileIn(root: string, path: string, make: boolean) {
  const all = pathParts(path);
  const name = all.pop();
  if (!name) throw new FolderError("a file needs a name");
  return join(walk(root, all, path, make), name);
}

/**
 * Where to read the file at `path`: with `follow`, a symlink as the file itself (not a folder on the way)
 * is followed, to a file anywhere, so one left in a space's folder opens like any other. The file is still
 * opened as a plain file.
 */
function readableAt(root: string, path: string, follow: boolean) {
  const file = fileIn(root, path, false);
  return follow ? followed(file) : file;
}

function open(file: string, path: string) {
  try {
    return openRegular(file, path, constants.O_RDONLY);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new DocNotFoundError(`there's no ${path}`);
    throw e;
  }
}

/** A path's parts, each a real name in its folder (see InnerFolder); none for "". */
function pathParts(path: string) {
  if (path !== "" && !InnerFolder.safeParse(path).success) throw new FolderError(`${path} isn't in the space's folder`);
  return path === "" ? [] : path.split("/");
}

/**
 * The plain file at `path` in the space's folder as a response, with `headers` and its length; a
 * HEAD reads none of it, so the file is closed at once.
 */
export function fileResponse(
  root: string,
  path: string,
  method: string,
  headers: Record<string, string>,
  follow = false,
): Response {
  const { size, body } = openFile(root, path, follow);
  const all = { ...headers, "content-length": String(size), "x-content-type-options": "nosniff" };
  if (method !== "HEAD") return new Response(body, { headers: all });
  void body.cancel();
  return new Response(null, { headers: all });
}

/** What a file is served as: an image as itself, anything else as plain text, so nothing runs. */
export const contentType = (path: string) => imageType(path) ?? "text/plain; charset=utf-8";

/** How a file's bytes are served: typed from its name, and sandboxed so that opening it runs nothing. */
export const fileHeaders = (path: string, download: boolean) => ({
  ...(download && {
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(path.slice(path.lastIndexOf("/") + 1))}`,
  }),
  "content-type": download ? "application/octet-stream" : contentType(path),
  "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
  "cache-control": "no-store",
});
