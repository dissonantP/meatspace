import { formatBytes, type MachineMoveCheck, type MachineMoveStatus } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Field";
import { ErrorState, LoadingState, ProgressState } from "../ui/StatePatterns";
import "./machine-move.css";
import { checkMove, startMove } from "./machineMove";

type OfferProps = {
  space: { id: string; name: string };
  host: string;
  /** The folder the space had on that host, if it had one. */
  folderThere?: string | undefined;
  /** Points the space at the host without copying anything. */
  onStartEmpty: () => void;
  onStarted: (status: MachineMoveStatus) => void;
  onClose: () => void;
};

/**
 * Another host for a space: moves its files and chat there, or starts empty. Says first what stands in the way and what
 * won't be the same.
 */
export function MachineMoveDialog({ space, host, folderThere, onStartEmpty, onStarted, onClose }: OfferProps) {
  // Subspaces go along unless they're left out; those that share the folder only when asked.
  const [subspaces, setSubspaces] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [check, setCheck] = useState<MachineMoveCheck>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const latest = useRef(0);
  const request = { host, subspaces, sharing };

  const look = () => {
    const turn = ++latest.current;
    setError(undefined);
    setChecking(true);
    checkMove(space.id, request)
      .then(
        (c) => turn === latest.current && setCheck(c),
        (e) => turn === latest.current && setError(errorText(e)),
      )
      .finally(() => turn === latest.current && setChecking(false));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: checked again when what's asked changes
  useEffect(look, [subspaces, sharing]);

  const start = () => {
    setChecking(true);
    startMove(space.id, request)
      .then(onStarted, (e) => setError(errorText(e)))
      .finally(() => setChecking(false));
  };

  return (
    <Dialog
      title={`Move ${space.name} to ${host}`}
      primary="Move files and chat"
      primaryDisabled={!check || checking || !!error || check.blockers.length > 0}
      onPrimary={start}
      footer={
        <button type="button" onClick={onStartEmpty}>
          {folderThere ? "Switch without copying" : "Start empty there"}
        </button>
      }
      onClose={onClose}
    >
      {error ? (
        <ErrorState message={error} onRetry={look} />
      ) : !check ? (
        <LoadingState label="Checking…" />
      ) : (
        <>
          <p className="ms-move-text">
            {checking
              ? "Checking…"
              : `Copies ${check.files.toLocaleString()} ${check.files === 1 ? "file" : "files"} (${formatBytes(check.bytes)}) and the chat. The old copy stays where it is.`}
          </p>
          {check.subspaces > 0 && (
            <Switch
              label={check.subspaces === 1 ? "With its subspace" : `With its ${check.subspaces} subspaces`}
              checked={subspaces}
              onChange={setSubspaces}
            />
          )}
          {check.sharing.length > 0 && (
            <Switch
              label={`With ${check.sharing.join(", ")}, which ${check.sharing.length === 1 ? "uses" : "use"} the same folder`}
              checked={sharing}
              onChange={setSharing}
            />
          )}
          <Points title="Can't move yet" points={check.blockers} blocking />
          {check.blockers.length > 0 && (
            <button type="button" className="ms-move-button" disabled={checking} onClick={look}>
              Check again
            </button>
          )}
          <Points title="What will be different" points={check.warnings} />
          <p className="ms-move-text">
            {folderThere
              ? `Switch without copying: it gets the folder it had there, ${folderThere}. The files and chat here stay behind.`
              : "Start empty there: in a new folder. The files and chat stay behind."}
          </p>
        </>
      )}
    </Dialog>
  );
}

type SwitchProps = {
  name: string;
  from: string;
  host: string;
  folderThere?: string | undefined;
  onSwitch: () => void;
  onClose: () => void;
};

/** Another host for a space that isn't on this machine, where nothing can be copied from. */
export function SwitchHostDialog({ name, from, host, folderThere, onSwitch, onClose }: SwitchProps) {
  return (
    <Dialog title={`Switch ${name} to ${host}`} narrow primary="Switch" onPrimary={onSwitch} onClose={onClose}>
      <p className="ms-move-text ms-move-leaves">{`Nothing is copied: its files and chat on ${from} stay behind.`}</p>
      <p className="ms-move-text">
        {folderThere ? `It gets the folder it had there: ${folderThere}.` : "It starts in a new folder there."}
      </p>
    </Dialog>
  );
}

const TITLES = { moving: "Moving", failed: "Couldn't move", done: "Moved" };

/** How a space's move goes, which it does with this closed too, or how it ended. */
export function MachineMoveProgress({
  name,
  status,
  onAgain,
  onClose,
}: {
  name: string;
  status: NonNullable<MachineMoveStatus>;
  /** Offers the move again, after it failed. */
  onAgain: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={`${TITLES[status.state]} ${name} to ${status.host}`}
      narrow
      footer={
        status.state === "failed" && (
          <button type="button" onClick={onAgain}>
            Check again
          </button>
        )
      }
      onClose={onClose}
    >
      {status.state === "moving" ? (
        <>
          <Progress status={status} />
          <p className="ms-move-text">You can close this: it goes on. The agent waits until it's done.</p>
        </>
      ) : status.state === "failed" ? (
        <>
          <ErrorState message={status.error} />
          <p className="ms-move-text">Nothing changed: it goes on where it was.</p>
        </>
      ) : (
        <Copies paths={status.copies} />
      )}
    </Dialog>
  );
}

const STEPS = {
  checking: "Checking…",
  files: "Copying files…",
  chat: "Copying the chat…",
  starting: "Starting there…",
};

function Progress({ status: { step, bytes, total } }: { status: Extract<MachineMoveStatus, { state: "moving" }> }) {
  if (step !== "files") return <ProgressState name="Move" label={STEPS[step]} />;
  const done = Math.min(bytes, total);
  return (
    <ProgressState
      name="Files copied"
      label={`${STEPS.files} ${formatBytes(done)} of ${formatBytes(total)}`}
      value={done}
      max={total}
    />
  );
}

function Copies({ paths }: { paths: string[] }) {
  if (!paths.length) return <p className="ms-move-text">It had no files.</p>;
  return (
    <div className="ms-move-points">
      <h3>The old copy is still where it was</h3>
      {paths.map((path) => (
        <code key={path}>{path}</code>
      ))}
    </div>
  );
}

function Points({ title, points, blocking }: { title: string; points: string[]; blocking?: boolean }) {
  if (!points.length) return null;
  return (
    <div className={blocking ? "ms-move-points blocking" : "ms-move-points"} role={blocking ? "alert" : undefined}>
      <h3>{title}</h3>
      <ul>
        {points.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
    </div>
  );
}
