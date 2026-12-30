import type { ReactNode } from "react";
import { Icon } from "../ui/Icon";
import { useStoredFlag } from "../ui/storedFlag";
import { ExpandRow } from "./ExpandRow";
import "./agent-turn.css";

const KEY = "ms.collapseAgentCalls";

/** Whether a turn another agent started shows as one row, kept per browser. */
export function useCollapseAgentCalls() {
  return useStoredFlag(KEY);
}

/** Another agent's message and everything done because of it, as one closed row that opens to them. */
export function AgentTurn({
  from,
  muted,
  children,
}: {
  from: string;
  /** Whether a flagged reply is inside. */
  muted?: boolean;
  children: ReactNode;
}) {
  const name = `Received message from ${from}`;
  return (
    <ExpandRow
      className="ms-agent-turn"
      icon="send"
      title={name}
      actions={muted && <Icon name="mute" label="Has muted messages" />}
      label={<b className="ms-xrow-name">{name}</b>}
      // Laid out as a turn is, so what's inside looks as it does with the setting off.
      body={<div className="ms-chat-turn ms-agent-turn-body">{children}</div>}
    />
  );
}
