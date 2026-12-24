import type { AgentSession } from "@meatspace/shared";
import { useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { StatusIcon } from "./SessionWorkList";
import { StopButton } from "./StopButton";

const KINDS: Record<string, string> = {
  subagent: "Subagent",
  monitor: "Monitor",
  shell: "Command",
  bash: "Command",
  local_bash: "Command",
};

/** The background work the agent has running (commands, Monitors, subagents), with Stop, which ends it all. */
export function BackgroundWork({
  spaceId,
  session,
  hidden,
}: {
  spaceId: string;
  session: AgentSession | undefined;
  /** Task ids listed elsewhere (the workflow list), so they show once. */
  hidden?: ReadonlySet<string>;
}) {
  const [error, setError] = useState<string>();
  const work = session?.backgroundWork?.filter((w) => !hidden?.has(w.id));
  if (!work?.length) return null;
  const stop = () => {
    setError(undefined);
    spaceAgentApi(spaceId)
      .cancel()
      .catch((e) => setError(errorText(e)));
  };
  return (
    <div className="ms-background" role="status">
      {work.map((w) => (
        <Row
          key={w.id}
          title={w.description}
          icons={<StatusIcon status="running" />}
          actions={work.length === 1 && <StopButton label="Stop background work" onClick={stop} />}
        >
          {(w.type && (KINDS[w.type] ?? w.type)) || "Background task"}
          {w.description ? `: ${w.description}` : ""}
        </Row>
      ))}
      {work.length > 1 && (
        <Row actions={<StopButton label="Stop all background work" text="Stop all" onClick={stop} />}>{""}</Row>
      )}
      {error && <ErrorState message={error} />}
    </div>
  );
}
