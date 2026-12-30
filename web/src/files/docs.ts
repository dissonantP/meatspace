import { ABSENT_VERSION, DocFile, DocFolderContents, DocIndex, DocRef, DocTree, FileEntry } from "@meatspace/shared";
import { api, postJson, putJson } from "../api";
import { ATTACHED } from "../chat/imagePaths";
import { atLink, linkedParts } from "../linked/address";
import { useList } from "../useList";

/** A space's docs API: the docs tree, each doc, docs folders, and any folder's entries for Files › All. */

const base = (space: string) => `/api/spaces/${encodeURIComponent(space)}`;
/** A doc's or folder's name in a URL, each part encoded on its own. */
const named = (name: string) => name.split("/").map(encodeURIComponent).join("/");
const docUrl = (space: string, name: string) => `${base(space)}/docs/${named(name)}`;
/** A file's bytes, for the plain viewer; one attached to a message (see `ATTACHED`) comes from its own folder. */
export const fileUrl = (space: string, path: string) =>
  atLink(
    path.startsWith(ATTACHED)
      ? `${base(space)}/attachment/${named(path.slice(ATTACHED.length))}`
      : `${base(space)}/file/${named(path)}`,
  );
/** The same file as a download (the browser saves it, whatever it is). */
export const downloadUrl = (space: string, path: string) => `${fileUrl(space, path)}?download`;
/** Has the browser save the file at `path`. */
export function downloadFile(space: string, path: string) {
  const a = document.createElement("a");
  a.href = downloadUrl(space, path);
  a.download = leaf(path);
  a.click();
}
/** Any file as text with its version, for the code editor. */
const textUrl = (space: string, path: string) => `${base(space)}/text/${named(path)}`;
const folderUrl = (space: string, name: string) => `${base(space)}/doc-folders/${named(name)}`;

const parseTree = (body: unknown) => DocTree.parse(body);
/** The space's docs and docs folders, with `refresh`. */
export const useDocTree = (space: string) => useList(`${base(space)}/doc-tree`, parseTree);

const parseIndex = (body: unknown) => DocIndex.parse(body);
/** A linked Meatspace's space has no index of its own here: its links lead only within it. */
const NO_INDEX: DocIndex = [];
/** Every space's docs, which wiki links lead to, with `refresh`. */
export function useDocIndex(space: string) {
  const linked = !!linkedParts(space);
  const index = useList(linked ? undefined : "/api/spaces/doc-index", parseIndex);
  return linked ? { ...index, list: NO_INDEX } : index;
}

/** The docs that link to `name`, in any space. */
export const getLinkedFrom = async (space: string, name: string) =>
  linkedParts(space) ? [] : DocRef.array().parse(await (await api(`${base(space)}/linked-from/${named(name)}`)).json());

const parseEntries = (body: unknown) => FileEntry.array().parse(body);
/** The entries of `dir` in the space's folder ("" for the folder itself). */
export const useFolderEntries = (space: string, dir: string) =>
  useList(`${base(space)}/files?dir=${encodeURIComponent(dir)}`, parseEntries);

export const getDoc = async (space: string, name: string) =>
  DocFile.parse(await (await api(docUrl(space, name))).json());

/** Saves over the version it was loaded at (ABSENT_VERSION for a new doc); a change made since is a 412. */
export const saveDoc = async (space: string, name: string, text: string, version: string) =>
  DocFile.parse(await (await putJson(docUrl(space, name), { text }, { "if-match": version })).json());

export const getTextFile = async (space: string, path: string) =>
  DocFile.parse(await (await api(textUrl(space, path))).json());

/** Saves any file over the version it was loaded at; a change made since is a 412. */
export const saveTextFile = async (space: string, path: string, text: string, version: string) =>
  DocFile.parse(await (await putJson(textUrl(space, path), { text }, { "if-match": version })).json());

export const createDoc = (space: string, name: string) => saveDoc(space, name, "", ABSENT_VERSION);
export const createFolder = (space: string, name: string) => postJson(`${base(space)}/doc-folders`, { name });

export type DocKind = "doc" | "folder";

/** Renames or moves a doc or a docs folder to its whole new name. */
export const moveEntry = (space: string, kind: DocKind, from: string, to: string) =>
  postJson(`${base(space)}/move-${kind === "doc" ? "doc" : "doc-folder"}`, { from, to });

export const deleteEntry = (space: string, kind: DocKind, name: string) =>
  api(kind === "doc" ? docUrl(space, name) : folderUrl(space, name), { method: "DELETE" });

export const folderContents = async (space: string, name: string) =>
  DocFolderContents.parse(await (await api(folderUrl(space, name))).json());

/** Where a doc linked from (or to) a doc in `from` is: its folder, then its space's name if it's another. */
export const docWhere = (space: string, spacePath: string, doc: string, from: string) =>
  [parentOf(doc), space === from ? "" : spacePath].filter(Boolean).join(" · ");

/** A name's last part, as its row and title show it. */
export const leaf = (name: string) => name.slice(name.lastIndexOf("/") + 1);
/** The folder a name is in, "" at the top. */
export const parentOf = (name: string) => name.slice(0, Math.max(0, name.lastIndexOf("/")));
/** `part` inside `folder` ("" for the top). */
export const join = (folder: string, part: string) => (folder ? `${folder}/${part}` : part);

/** The first of `base`, `base 2`, `base 3`… that isn't taken in `folder`. */
export function freeName(taken: Iterable<string>, folder: string, base: string) {
  const names = new Set(taken);
  for (let i = 1; ; i++) {
    const name = join(folder, i === 1 ? base : `${base} ${i}`);
    if (!names.has(name)) return name;
  }
}

/** A name that is `name` or anything inside it moved to sit under `to` instead of `from`. */
export const renamed = (name: string, from: string, to: string) =>
  name === from ? to : name.startsWith(`${from}/`) ? `${to}${name.slice(from.length)}` : name;

/** The folders above `name`, from the top. */
export function ancestors(name: string): string[] {
  const parts = name.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}
