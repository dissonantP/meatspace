import type { AgentCrash } from "@meatspace/shared";
import { cliName } from "../agentClis";
import { Glyph } from "../ui/Icon";
import { StateIndicator } from "../ui/State";
import { ErrorState } from "../ui/StatePatterns";
import { AlertCard } from "./AlertCard";
import "./alert-card.css";

/** When it crashed: the time today, else the date and time. */
function when(at: string) {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return today
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/** How it ended: its exit code or the signal that ended it, once known. */
const how = ({ exitCode, signal }: AgentCrash) =>
  exitCode !== undefined ? `code\u00a0${exitCode}` : signal ? `signal\u00a0${signal}` : undefined;

/**
 * The end of a chat whose agent crashed: when it exited and how, with Restart; or, while it restarts,
 * the restarting state. `error` is why the last restart failed.
 */
export function CrashCard({
  cli,
  crash,
  restarting,
  error,
  onRestart,
}: {
  cli: string;
  crash?: AgentCrash;
  restarting: boolean;
  error?: string;
  onRestart: () => void;
}) {
  const name = cliName(cli);
  if (restarting)
    return (
      <div className="ms-alert-card restarting" role="status">
        <span className="ms-icon">
          <StateIndicator state="restarting" dot />
        </span>
        <span className="ms-alert-card-text">Restarting {name}…</span>
      </div>
    );
  const said = [`${name} exited`, crash && how(crash), crash && when(crash.at)].filter(Boolean).join("\u00a0· ");
  return (
    <div className="ms-alert-card-wrap">
      <AlertCard
        action={
          <button type="button" className="primary" onClick={onRestart}>
            <Glyph name="reset" />
            Restart
          </button>
        }
      >
        {said}
      </AlertCard>
      {error && <ErrorState message={error} />}
    </div>
  );
}
