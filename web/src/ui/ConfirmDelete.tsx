import { type ReactNode, useState } from "react";
import { errorText } from "../api";
import { Dialog } from "./Dialog";
import { ErrorState } from "./StatePatterns";

/** Asks before deleting `name` (the title is "<verb> <name>?"); `onDelete` does it, and its failure shows here. */
export function ConfirmDelete({
  name,
  what,
  verb = "Delete",
  action = verb,
  onDelete,
  onClose,
}: {
  name: string;
  /** What goes, if more than its name says (e.g. a skill's whole folder). */
  what?: ReactNode;
  /** What it does, e.g. "Remove" for something that isn't destroyed. */
  verb?: string;
  /** The button's label, e.g. "Delete 3 docs"; the verb by default. */
  action?: string;
  onDelete: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string>();
  const remove = async () => {
    setDeleting(true);
    setError(undefined);
    try {
      await onDelete();
    } catch (e) {
      setError(errorText(e));
      setDeleting(false);
    }
  };
  return (
    <Dialog
      title={`${verb} ${name}?`}
      narrow
      primary={deleting ? `${verb === "Delete" ? "Deleting" : verb}…` : action}
      danger
      primaryDisabled={deleting}
      onPrimary={() => void remove()}
      onClose={onClose}
    >
      {what && <div>{what}</div>}
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}

/** Delete in an edit dialog's footer, which opens ConfirmDelete. */
export function DeleteButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="ms-delete" onClick={onClick}>
      Delete
    </button>
  );
}
