import type { ReactNode } from "react";
import { EmptyState } from "../ui/StatePatterns";
import { type Entry, EntryRow, type EntryRowProps } from "./DocTreeRows";
import { leaf } from "./docs";
import { NameInput } from "./NameInput";

type Props = Omit<EntryRowProps, "entry" | "depth" | "lead" | "actions"> & {
  /** The open folder; none for the top of the docs. */
  folder?: string;
  /** What the top of the docs is called: the space's folder. */
  rootName: string;
  entries: Entry[];
  /** How many docs a folder has, at any depth. */
  docsIn: (folder: string) => number;
  crumbs?: ReactNode;
  /** New doc and New folder, then the folder's ⋯ menu. */
  actions: ReactNode;
  /** The folder's title takes focus, ready to type over (Rename in its menu). */
  editTitle?: boolean;
  /** Renames the open folder; why it failed, if it did. Unset at the top. */
  onRenameFolder?: (to: string) => Promise<string | undefined>;
  onTitleDone: () => void;
  onNewDoc: () => void;
};

/** An open docs folder (or the top of the docs): its name as an editable title, and what's in it. */
export function FolderPage({
  folder,
  rootName,
  entries,
  docsIn,
  crumbs,
  actions,
  editTitle,
  onRenameFolder,
  onTitleDone,
  onNewDoc,
  ...row
}: Props) {
  return (
    <article className="ms-doc">
      <header className="ms-doc-head">
        {crumbs}
        <div className="ms-doc-titlebar">
          {folder === undefined || !onRenameFolder ? (
            <h2 className="ms-doc-title">{rootName}</h2>
          ) : (
            <NameInput
              name={leaf(folder)}
              label="Folder name"
              className="ms-doc-title"
              autoFocus={editTitle}
              onRename={onRenameFolder}
              onDone={onTitleDone}
            />
          )}
          {actions}
        </div>
      </header>
      {entries.length ? (
        <div className="ms-doc-list">
          {entries.map((e) => (
            <EntryRow
              key={`${e.kind}:${e.name}`}
              {...row}
              entry={e}
              actions={
                e.kind === "folder" && (
                  <span className="ms-doc-count" title="Docs in it">
                    {docsIn(e.name)}
                  </span>
                )
              }
            />
          ))}
        </div>
      ) : (
        <EmptyState
          label="No docs"
          action={
            <button type="button" onClick={onNewDoc}>
              New doc
            </button>
          }
        />
      )}
    </article>
  );
}
