import { type DocIndex, type DocTree, resolveLink } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { errorText } from "../api";
import type { FilesPlace } from "../route";
import type { MenuItem } from "../ui/Menu";
import type { Entry } from "./DocTreeRows";
import { ancestors, createDoc, createFolder, deleteEntry, freeName, join, moveEntry, parentOf, renamed } from "./docs";

export type DocsPlace = Extract<FilesPlace, { view: "docs" }>;

/** A name being edited: in the tree, in an open folder's list, or in the open doc's or folder's title. */
export type Renaming = { entry: Entry; in: "tree" | "page" | "title" };

const placeOf = (e?: Entry): DocsPlace => (e ? { view: "docs", [e.kind]: e.name } : { view: "docs" });
const inside = (name: string, e: Entry) => name === e.name || (e.kind === "folder" && name.startsWith(`${e.name}/`));

/**
 * What Files › Docs does: which doc or folder is open, which folders are expanded, and making,
 * renaming, moving and deleting docs and folders (each refreshing the tree after it). New docs and
 * folders go in the open folder, or the open doc's. Following a wiki link to a doc that isn't there
 * makes it. A failed action's message is `failed`.
 */
export function useDocEdits({
  space,
  place,
  onPlace,
  refresh,
  narrow,
  openElsewhere,
}: {
  space: string;
  place: DocsPlace;
  /** Opens a doc or folder (or the top, with none); `replace` for a rename or move of the open one. */
  onPlace: (place: DocsPlace, replace?: boolean) => void;
  refresh: () => Promise<unknown>;
  /** Whether the tree and the page take turns (see useNarrow). */
  narrow: boolean;
  /** Opens a doc in another space. */
  openElsewhere: (space: string, doc: string) => void;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<Renaming>();
  const [dialog, setDialog] = useState<{ action: "move" | "delete"; entry: Entry }>();
  const [failed, setFailed] = useState<string>();
  const flushOpen = useRef<() => Promise<void>>(async () => {});
  const docKey = useOpenDocKey();

  const open: Entry | undefined = place.doc
    ? { kind: "doc", name: place.doc }
    : place.folder
      ? { kind: "folder", name: place.folder }
      : undefined;
  // What's open shows in the tree: the folders above it, and a folder itself, are expanded.
  const openName = open?.name;
  useEffect(() => {
    if (openName) setExpanded((e) => new Set([...e, ...ancestors(openName), ...(place.folder ? [openName] : [])]));
  }, [openName, place.folder]);

  const go = (e?: Entry, replace = false) => onPlace(placeOf(e), replace);
  const target = open?.kind === "folder" ? open.name : open ? parentOf(open.name) : "";

  /** Runs an action and refreshes the tree; whether it worked, its failure shown otherwise. */
  const run = async (action: () => Promise<unknown>) => {
    setFailed(undefined);
    try {
      await action();
      return true;
    } catch (e) {
      setFailed(errorText(e));
      return false;
    } finally {
      await refresh();
    }
  };
  const newDoc = (tree: DocTree) =>
    run(async () => {
      const name = freeName(tree.docs, target, "Untitled");
      await createDoc(space, name);
      setRenaming({ entry: { kind: "doc", name }, in: "title" });
      go({ kind: "doc", name });
    });
  const newFolder = (tree: DocTree) =>
    run(async () => {
      const name = freeName(tree.folders, target, "New folder");
      await createFolder(space, name);
      if (target) setExpanded((e) => new Set([...e, target]));
      // Named in the list that shows: when they take turns and a folder is open, that's the folder's.
      setRenaming({ entry: { kind: "folder", name }, in: narrow && open ? "page" : "tree" });
    });
  /** Opens the doc a wiki link leads to (in this space or another), made first if there's none. */
  const followLink = (index: DocIndex, target: string) =>
    run(async () => {
      const to = resolveLink(target, space, index);
      if (!to) return;
      if (!to.exists) await createDoc(to.space, to.doc);
      if (to.space === space) go({ kind: "doc", name: to.doc });
      else openElsewhere(to.space, to.doc);
    });
  /** Moves `e` to its whole new name `to`, keeping open what was open. */
  const move = async (e: Entry, to: string) => {
    if (open && inside(open.name, e)) await flushOpen.current();
    await moveEntry(space, e.kind, e.name, to);
    setExpanded((x) => new Set([...x].map((f) => renamed(f, e.name, to))));
    if (!open || !inside(open.name, e)) return;
    const now = renamed(open.name, e.name, to);
    if (open.kind === "doc") docKey.renamed(now);
    go({ kind: open.kind, name: now }, true);
  };
  // The tree is read again before leaving the doc: beside the tree, leaving one opens the first doc
  // it lists, which mustn't be the one just deleted.
  const remove = async (e: Entry) => {
    try {
      await deleteEntry(space, e.kind, e.name);
    } finally {
      await refresh();
    }
    if (open && inside(open.name, e))
      go(parentOf(e.name) ? { kind: "folder", name: parentOf(e.name) } : undefined, true);
  };

  return {
    open,
    go,
    target,
    expanded,
    toggle: (folder: string, to: boolean) =>
      setExpanded((e) => new Set(to ? [...e, folder] : [...e].filter((x) => x !== folder))),
    renaming,
    doneRenaming: () => setRenaming(undefined),
    dialog,
    closeDialog: () => setDialog(undefined),
    failed,
    flushOpen,
    docKey,
    newDoc,
    newFolder,
    followLink,
    /** Renames `e` to the name `part` in the same folder; why it failed, if it did (shown on the name, not here). */
    rename: async (e: Entry, part: string) => {
      try {
        await move(e, join(parentOf(e.name), part));
      } catch (err) {
        return errorText(err);
      } finally {
        await refresh();
      }
    },
    /** For the dialogs, which show their own failure. */
    move: (e: Entry, to: string) => move(e, to).finally(refresh),
    remove,
    /** A doc's or folder's ⋯ menu, in the list (or title) `where`, where Rename edits its name. */
    menuFor: (e: Entry, where: Renaming["in"]): MenuItem[] => [
      { label: "Rename", icon: "rename", onSelect: () => setRenaming({ entry: e, in: where }) },
      { label: "Move to…", icon: "move", onSelect: () => setDialog({ action: "move", entry: e }) },
      { label: "Delete", icon: "trash", danger: true, onSelect: () => setDialog({ action: "delete", entry: e }) },
    ],
  };
}

/**
 * The open doc's key: kept while it's renamed or moved (so its page stays as it is, focus and all),
 * and a new one whenever any other doc opens, even under a name an earlier doc had.
 */
function useOpenDocKey() {
  const at = useRef<{ name?: string; key: number; renamedTo?: string }>({ key: 0 });
  return {
    renamed: (to: string) => {
      at.current.renamedTo = to;
    },
    of: (name: string) => {
      const { name: was, key, renamedTo } = at.current;
      if (name !== was) at.current = { name, key: name === renamedTo ? key : key + 1 };
      return at.current.key;
    },
  };
}
