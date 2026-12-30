import { useState } from "react";
import { Dialog } from "../ui/Dialog";
import { CommandFailed, useMachineCommand } from "./TurnOn";

type Props = {
  machine: string;
  /** The files the server may ask to have replaced. */
  take: string[];
  /** Every file the machine kept, where some are only replaced by a command there; else empty. */
  all: string[];
  label?: string;
  /** Among many of them, as in a table, it isn't the one thing to do. */
  plain?: boolean;
  done: () => void;
};

/**
 * Replaces a machine's own versions with the shared ones. Where that takes the command on the machine, which replaces
 * every file it kept, those are listed first.
 */
export function UseShared({ machine, take, all, label = "Use the shared ones", plain, done }: Props) {
  const { running, failed, run } = useMachineCommand(machine, done);
  const [asking, setAsking] = useState(false);
  const start = () => (all.length ? setAsking(true) : void run("take", { paths: take }));
  return (
    <>
      <button type="button" className={plain ? undefined : "primary"} disabled={running} onClick={start}>
        {running ? "Replacing…" : label}
      </button>
      {failed && <CommandFailed machine={machine} failed={failed} />}
      {asking && (
        <Dialog
          title={`Replace ${all.length === 1 ? "this file" : "these files"} on ${machine}?`}
          primary="Replace"
          onPrimary={() => {
            setAsking(false);
            void run("take-all");
          }}
          onClose={() => setAsking(false)}
        >
          <p className="ms-dialog-text">
            Meatspace runs <code>shared-instructions take</code> there, which replaces every file of its own below with
            the shared one, as it is now. A copy of each stays on {machine}.
          </p>
          <p className="ms-dialog-text">
            Some of these are scripts, or belong to a skill that {machine}'s own settings run. The shared versions will
            run there.
          </p>
          <ul>
            {all.map((path) => (
              <li key={path}>
                <code>{path}</code>
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </>
  );
}
