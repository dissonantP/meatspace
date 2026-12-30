import type { MachineMoveStatus } from "@meatspace/shared";
import { useEffect, useState } from "react";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { MachineMoveDialog, MachineMoveProgress } from "./MachineMoveDialog";
import { machineOf } from "./machine";
import { moveStatus } from "./machineMove";
import { getSpace, updateSpace } from "./spaceSettings";
import type { Space } from "./spaces";

const STATUS_MS = 1000;

/**
 * The move to another machine that dropping a space there asks for: the same one its settings offer, asked about
 * first, then followed until it's over. It goes on with the dialog closed.
 */
export function DropMove({
  space,
  host,
  onChanged,
  onClose,
}: {
  space: Space;
  host: string;
  onChanged: () => void;
  onClose: () => void;
}) {
  const [folderThere, setFolderThere] = useState<{ path: string | undefined }>();
  const [move, setMove] = useState<MachineMoveStatus>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    getSpace(space.id).then(
      (s) => setFolderThere({ path: s.settings.folders?.[host]?.path }),
      (e) => setError(errorText(e)),
    );
  }, [space.id, host]);
  const moving = move?.state === "moving";
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the move starts or ends
  useEffect(() => {
    if (move?.state === "done") onChanged();
    if (!moving) return;
    const timer = setInterval(() => void moveStatus(space.id).then(setMove, () => {}), STATUS_MS);
    return () => clearInterval(timer);
  }, [move?.state]);
  if (move)
    return <MachineMoveProgress name={space.name} status={move} onAgain={() => setMove(null)} onClose={onClose} />;
  if (error || !folderThere)
    return (
      <Dialog title={`Move ${space.name} to ${host}`} narrow onClose={onClose}>
        {error ? <ErrorState message={error} /> : <LoadingState />}
      </Dialog>
    );
  // A folder is on one machine: there it starts from Auto, or the one it had there.
  const startEmpty = () =>
    updateSpace(space.id, { settings: { host, folder: { kind: "auto" } } }).then(
      () => {
        onChanged();
        onClose();
      },
      (e) => setError(errorText(e)),
    );
  return (
    <MachineMoveDialog
      space={space}
      from={machineOf(space)}
      host={host}
      folderThere={folderThere.path}
      onStartEmpty={() => void startEmpty()}
      onStarted={setMove}
      onClose={onClose}
    />
  );
}
