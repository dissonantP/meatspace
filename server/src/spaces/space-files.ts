import type { DocFile, DocFolderContents, DocTree, FileEntry } from "@meatspace/shared";
import type { CommandPrefix } from "../agents/host-exec";
import { versionOf } from "../version";
import {
  checkVersionOf,
  DocNotFoundError,
  docFolderContents,
  docTreeAsync,
  type FileKind,
  makeDocFolder,
  moveDoc,
  moveDocFolder,
  readDoc,
  removeDoc,
  removeDocFolder,
  walk,
  writeDoc,
} from "./docs";
import { fileKind, fileResponse, listFiles, makeFolder, readTextFile, writeTextFile } from "./files";

/**
 * A space's folder, wherever its host is: its docs (see docs.ts), and any file or folder in it by
 * its path from the folder (see files.ts). Nothing outside the folder is reached: paths are walked
 * one folder at a time, never through a symlink. Fails as docs.ts does, plus HostError when the
 * host can't be reached.
 */
export interface SpaceFiles {
  /** Another host's folder, for reading many on one host in one run (remote-files.ts docTreesOn). */
  remote?: { prefix: CommandPrefix; root: string };
  docTree(): Promise<DocTree>;
  readDoc(name: string, follow?: boolean): Promise<DocFile>;
  /** See docs.ts writeDoc. */
  writeDoc(name: string, text: string, version?: string): Promise<DocFile>;
  makeDocFolder(name: string): Promise<void>;
  moveDoc(from: string, to: string): Promise<void>;
  moveDocFolder(from: string, to: string): Promise<void>;
  removeDoc(name: string): Promise<void>;
  removeDocFolder(name: string): Promise<void>;
  docFolderContents(name: string): Promise<DocFolderContents>;
  /** The entries of the folder `dir` ("" for the space's folder), folders first. */
  listFiles(dir: string): Promise<FileEntry[]>;
  /** The plain file at `path` as a response, with `headers` and its length (see files.ts). */
  fileResponse(path: string, method: string, headers: Record<string, string>, follow?: boolean): Promise<Response>;
  /** The text of the plain file at `path`; NotTextError if it isn't text (see files.ts textOf). */
  readText(path: string, follow?: boolean): Promise<string>;
  /** Writes the plain file at `path`, making it and its folders if they aren't there. */
  writeText(path: string, text: string): Promise<void>;
  /** What's at `path`, if anything (nothing if a folder on the way isn't there). */
  kind(path: string): Promise<FileKind | undefined>;
  /** Makes the folder `path`, and its folders, refused (DocExistsError) if something's there already. */
  makeFolder(path: string): Promise<void>;
  /** The texts of the docs `names`, in order (for following links across many docs at once). */
  readDocs(names: string[]): Promise<string[]>;
  /**
   * The folder `path` as a folder on this machine, for running what's in it here: itself for a space
   * here, a copy of it otherwise. `done` lets it go (deleting a copy).
   */
  onThisMachine(path: string): Promise<{ path: string; done(): void }>;
}

/** The space's folder `root` on this machine. */
export const localFiles = (root: string): SpaceFiles => ({
  docTree: () => docTreeAsync(root),
  readDoc: async (name, follow) => readDoc(root, name, follow),
  writeDoc: async (name, text, version) => writeDoc(root, name, text, version),
  makeDocFolder: async (name) => makeDocFolder(root, name),
  moveDoc: async (from, to) => moveDoc(root, from, to),
  moveDocFolder: async (from, to) => moveDocFolder(root, from, to),
  removeDoc: async (name) => removeDoc(root, name),
  removeDocFolder: async (name) => removeDocFolder(root, name),
  docFolderContents: async (name) => docFolderContents(root, name),
  listFiles: async (dir) => listFiles(root, dir),
  fileResponse: async (path, method, headers, follow) => fileResponse(root, path, method, headers, follow),
  readText: async (path, follow) => readTextFile(root, path, follow),
  writeText: async (path, text) => writeTextFile(root, path, text),
  kind: async (path) => fileKind(root, path),
  makeFolder: async (path) => makeFolder(root, path),
  readDocs: async (names) =>
    names.map((name) => {
      try {
        return readDoc(root, name).text;
      } catch (e) {
        // Gone since it was listed.
        if (e instanceof DocNotFoundError) return "";
        throw e;
      }
    }),
  onThisMachine: async (path) => ({ path: walk(root, path.split("/"), path, false), done: () => undefined }),
});

/** The text file at `path` in a space's folder, with its version, as a doc is read. */
export async function readVersioned(files: SpaceFiles, path: string, follow = false): Promise<DocFile> {
  const text = await files.readText(path, follow);
  return { name: path, text, version: versionOf(text) };
}

/** Writes the text file at `path`, only over the `version` it was loaded at (see docs.ts checkVersion); never over a file that isn't text. */
export async function writeVersioned(files: SpaceFiles, path: string, text: string, version: string): Promise<DocFile> {
  await checkVersionOf(path, () => files.readText(path, true), version);
  await files.writeText(path, text);
  return { name: path, text, version: versionOf(text) };
}
