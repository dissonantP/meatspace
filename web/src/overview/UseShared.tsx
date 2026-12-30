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

/** What the files are called, each once: a skill by its folder, not by every file in it. */
export const namesIn = (paths: string[]) => [
  ...new Set(paths.map((path) => (path.split("/")[1] ?? path).replace(/\.md$/, ""))),
];

/**
 * Replaces a machine's own versions with the shared ones. Where that takes the command on the machine, which replaces
 * every file it kept, those are listed first.
 */
export function UseShared({ machine, take, all, label = "Use shared version", plain, done }: Props) {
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
          title={`Use your shared versions on ${machine}?`}
          primary="Replace"
          onPrimary={() => {
            setAsking(false);
            void run("take-all");
          }}
          onClose={() => setAsking(false)}
        >
          <p className="ms-dialog-text">
            {machine}'s own versions of these are replaced, and a backup of each stays on {machine}. Some of them
            include programs, so your shared programs will run there.
          </p>
          <ul>
            {namesIn(all).map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </Dialog>
      )}
    </>
  );
}
