import { MachineCommandResult } from "@meatspace/shared";
import { useState } from "react";
import { ToCopy } from "../admin/MachineStatus";
import { api, errorText, postJson } from "../api";
import { ErrorState } from "../ui/StatePatterns";

/** Runs one of the client's own commands on a machine, and keeps how it went. */
export function useMachineCommand(machine: string, done: () => void) {
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState<{ error: string; command?: string }>();
  /** Whether it worked. */
  const run = async (path: string, body?: unknown) => {
    setRunning(true);
    setFailed(undefined);
    let worked = true;
    const url = `/api/machines/${encodeURIComponent(machine)}/${path}`;
    try {
      const res = await (body === undefined ? api(url, { method: "POST" }) : postJson(url, body));
      // `take` answers with nothing: how it went shows in what the machine kept.
      if (res.status !== 204) {
        const { error, command } = MachineCommandResult.parse(await res.json());
        if (error) {
          worked = false;
          setFailed({ error, command });
        }
      }
    } catch (e) {
      worked = false;
      setFailed({ error: errorText(e) });
    }
    done();
    setRunning(false);
    return worked;
  };
  return { running, failed, run };
}

/** What a command said when it didn't work, and the command, to run by hand. */
export function CommandFailed({ machine, failed }: { machine: string; failed: { error: string; command?: string } }) {
  return (
    <div className="ms-need-failed">
      <ErrorState message={failed.error} />
      {failed.command && <ToCopy label={`To do it by hand, run on ${machine}`} text={failed.command} />}
    </div>
  );
}

type TurnOnProps = {
  machine: string;
  what: "text" | "code";
  /** Not the one filled button where it stands. */
  plain?: boolean;
  done: () => void;
};

/** Turn on: sharing text, or hooks and workflows, on a machine. */
export function TurnOn({ machine, what, plain, done }: TurnOnProps) {
  const { running, failed, run } = useMachineCommand(machine, done);
  return (
    <>
      <button
        type="button"
        className={plain ? undefined : "primary"}
        disabled={running}
        onClick={() => void run("turn-on", { what })}
      >
        {running ? "Turning on…" : "Turn on"}
      </button>
      {failed && <CommandFailed machine={machine} failed={failed} />}
    </>
  );
}
