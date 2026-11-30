import type { DocTree } from "@meatspace/shared";
import { Fragment, type ReactNode } from "react";
import { Icon, IconButton } from "../ui/Icon";
import type { MenuItem } from "../ui/Menu";
import { Row } from "../ui/Row";
import { type DocKind, leaf, parentOf } from "./docs";
import { NameInput } from "./NameInput";

export type Entry = { kind: DocKind; name: string };

/** Each folder's folders and docs, folders first, each by name. */
export function childrenOf(tree: DocTree): Map<string, Entry[]> {
  const map = new Map<string, Entry[]>();
  const add = (e: Entry) => map.set(parentOf(e.name), [...(map.get(parentOf(e.name)) ?? []), e]);
  const byLeaf = (a: string, b: string) => leaf(a).localeCompare(leaf(b));
  for (const name of [...tree.folders].sort(byLeaf)) add({ kind: "folder", name });
  for (const name of [...tree.docs].sort(byLeaf)) add({ kind: "doc", name });
  return map;
}

/** How many docs are in `folder`, at any depth. */
export const docsIn = (tree: DocTree, folder: string) => tree.docs.filter((d) => d.startsWith(`${folder}/`)).length;

export type EntryRowProps = {
  entry: Entry;
  open?: Entry;
  onOpen: (e: Entry) => void;
  menuFor: (e: Entry) => MenuItem[];
  /** The entry whose name is being edited in its row. */
  renaming?: Entry;
  /** Renames it; why it failed, if it did. */
  onRename: (e: Entry, to: string) => Promise<string | undefined>;
  onRenameDone: () => void;
  depth?: number;
  /** The first icon slot, before the kind's icon (the tree's chevron). */
  lead?: ReactNode;
  actions?: ReactNode;
};

export const same = (a?: Entry, b?: Entry) => !!a && !!b && a.kind === b.kind && a.name === b.name;

/** A doc's or folder's row: its icon and name (or the name being edited), and its ⋯ menu. */
export function EntryRow({
  entry,
  open,
  onOpen,
  menuFor,
  renaming,
  onRename,
  onRenameDone,
  depth,
  lead,
  actions,
}: EntryRowProps) {
  const name = leaf(entry.name);
  const editing = same(entry, renaming);
  return (
    <Row
      depth={depth}
      selected={same(entry, open)}
      icons={
        <>
          {lead}
          <Icon name={entry.kind === "doc" ? "page" : "dir"} />
        </>
      }
      {...(editing ? {} : { onOpen: () => onOpen(entry), menu: menuFor(entry), actions })}
      title={name}
    >
      {editing ? (
        <NameInput
          name={name}
          label={`Rename ${name}`}
          autoFocus
          onRename={(to) => onRename(entry, to)}
          onDone={onRenameDone}
        />
      ) : (
        name
      )}
    </Row>
  );
}

/** The docs tree: folders and docs as an outline, a chevron opening a folder in place. */
export function DocTreeRows({
  byFolder,
  expanded,
  onToggle,
  folder = "",
  depth = 0,
  ...row
}: Omit<EntryRowProps, "entry" | "depth" | "lead" | "actions"> & {
  /** Each folder's entries (childrenOf). */
  byFolder: Map<string, Entry[]>;
  expanded: ReadonlySet<string>;
  onToggle: (folder: string, open: boolean) => void;
  folder?: string;
  depth?: number;
}) {
  return (byFolder.get(folder) ?? []).map((e) => {
    const isOpen = e.kind === "folder" && expanded.has(e.name);
    const hasChildren = e.kind === "folder" && !!byFolder.get(e.name)?.length;
    return (
      <Fragment key={`${e.kind}:${e.name}`}>
        <EntryRow
          {...row}
          entry={e}
          depth={depth}
          lead={
            hasChildren ? (
              <IconButton
                name={isOpen ? "down" : "right"}
                label={`${isOpen ? "Collapse" : "Expand"} ${leaf(e.name)}`}
                aria-expanded={isOpen}
                className="ghost"
                tabIndex={-1}
                onClick={() => onToggle(e.name, !isOpen)}
              />
            ) : (
              <span className="ms-icon" />
            )
          }
        />
        {isOpen && (
          <DocTreeRows
            {...row}
            byFolder={byFolder}
            expanded={expanded}
            onToggle={onToggle}
            folder={e.name}
            depth={depth + 1}
          />
        )}
      </Fragment>
    );
  });
}
