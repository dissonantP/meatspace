import type { SpaceDeleted, SpaceDeletion } from "@meatspace/shared";
import { useEffect, useState } from "react";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Field";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { deleteSpace, deletionOf, type Space } from "./spaces";

export type DeleteSpaceDialogProps = {
  space: Space;
  onDeleted: () => void;
  onClose: () => void;
};

/**
 * Confirms deleting a space: how many subspaces go with it, and “Also delete its files” only when
 * there are files the deletion would remove.
 */
export function DeleteSpaceDialog({ space, onDeleted, onClose }: DeleteSpaceDialogProps) {
  const [deletion, setDeletion] = useState<SpaceDeletion | { error: string }>();
  const [files, setFiles] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string>();
  const [kept, setKept] = useState<SpaceDeleted["kept"]>();

  const load = () => {
    setDeletion(undefined);
    deletionOf(space.id).then(setDeletion, (e) => setDeletion({ error: errorText(e) }));
  };
  useEffect(load, [space.id]);

  const remove = async () => {
    setDeleting(true);
    setError(undefined);
    try {
      const result = await deleteSpace(space.id, files);
      if (result.kept.length === 0) return onDeleted();
      setKept(result.kept);
      setDeleting(false);
    } catch (e) {
      setError(errorText(e));
      setDeleting(false);
    }
  };

  return (
    <Dialog
      title={kept ? `Deleted ${space.name}` : `Delete ${space.name}?`}
      narrow
      primary={kept ? "OK" : deleting ? "Deleting…" : "Delete"}
      danger={!kept}
      primaryDisabled={!kept && (!deletion || "error" in deletion || deleting)}
      onPrimary={kept ? onDeleted : () => void remove()}
      onClose={kept ? onDeleted : onClose}
    >
      {kept ? (
        <>
          <div>These folders were kept so nothing unmerged is lost:</div>
          {kept.map((k) => (
            <div key={k.path}>
              <code>{k.path}</code>: {k.reason}
            </div>
          ))}
        </>
      ) : !deletion ? (
        <LoadingState />
      ) : "error" in deletion ? (
        <ErrorState message={deletion.error} onRetry={load} />
      ) : (
        <>
          {deletion.subspaces > 0 && (
            <div>
              {deletion.subspaces === 1 ? "Its subspace goes" : `Its ${deletion.subspaces} subspaces go`} with it.
            </div>
          )}
          {deletion.files && <Switch label="Also delete its files" checked={files} onChange={setFiles} />}
        </>
      )}
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
