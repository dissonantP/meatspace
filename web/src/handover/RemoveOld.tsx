import type { HandoverGrant } from "@meatspace/shared";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { removeOldCopies, someNames } from "./handover";

/** Asks before removing what's left here of spaces that were handed over. */
export function RemoveOld({ grant, onClose, onRemoved }: Props) {
  return (
    <ConfirmDelete
      name={grant.spaces.length === 1 ? "the old copy" : `${grant.spaces.length} old copies`}
      verb="Remove"
      what={`${someNames(grant.spaces)}. Removes their chats and settings here. Files, folders and worktrees stay. Other spaces under them stay too, and move up in the tree.`}
      onDelete={async () => {
        await removeOldCopies(grant.id);
        onRemoved();
      }}
      onClose={onClose}
    />
  );
}

type Props = { grant: HandoverGrant; onClose: () => void; onRemoved: () => void };
