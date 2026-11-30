import { useEffect, useState } from "react";
import { errorText } from "../api";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import type { Entry } from "./DocTreeRows";
import { folderContents, leaf } from "./docs";

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Asks before deleting a doc, or a folder with how many docs (or files, if it has others too) go with it. */
export function DeleteEntry({
  space,
  entry,
  onDelete,
  onClose,
}: {
  space: string;
  entry: Entry;
  onDelete: () => Promise<void>;
  onClose: () => void;
}) {
  const isFolder = entry.kind === "folder";
  const [contents, setContents] = useState<{ action: string; what?: string }>();
  useEffect(() => {
    if (!isFolder) return setContents({ action: "Delete" });
    folderContents(space, entry.name).then(
      ({ docs, files }) =>
        setContents({
          action:
            files === 0 ? "Delete" : files === docs ? `Delete ${count(docs, "doc")}` : `Delete ${count(files, "file")}`,
        }),
      (e) => setContents({ action: "Delete", what: `Everything in it goes too. ${errorText(e)}` }),
    );
  }, [space, entry.name, isFolder]);
  if (!contents) return null;
  return (
    <ConfirmDelete
      name={leaf(entry.name)}
      action={contents.action}
      what={contents.what}
      onDelete={onDelete}
      onClose={onClose}
    />
  );
}
