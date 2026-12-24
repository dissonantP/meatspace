import { ConfirmDelete } from "../ui/ConfirmDelete";

/** Asks before unsaved changes in a workflow's editor go. */
export function DiscardChanges({
  what = "This workflow has changes that aren't saved.",
  onDiscard,
  onClose,
}: {
  what?: string;
  onDiscard: () => void;
  onClose: () => void;
}) {
  return (
    <ConfirmDelete
      name="changes"
      verb="Discard"
      action="Discard changes"
      what={what}
      onDelete={async () => onDiscard()}
      onClose={onClose}
    />
  );
}
