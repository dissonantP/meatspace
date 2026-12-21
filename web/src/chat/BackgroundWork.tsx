import type { AgentSession } from "@meatspace/shared";
import { useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";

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
      {work.map((w, i) => (
        <Row
          key={w.id}
          title={w.description}
          icons={
            i === 0 && work.length === 1 ? (
              <IconButton name="stop" label="Stop background work" className="ghost" onClick={stop} />
            ) : undefined
          }
        >
          {(w.type && (KINDS[w.type] ?? w.type)) || "Background task"}
          {w.description ? `: ${w.description}` : ""}
        </Row>
      ))}
      {work.length > 1 && (
        <Row icons={<IconButton name="stop" label="Stop all background work" className="ghost" onClick={stop} />} muted>
          Stop all
        </Row>
      )}
      {error && <ErrorState message={error} />}
    </div>
  );
}
