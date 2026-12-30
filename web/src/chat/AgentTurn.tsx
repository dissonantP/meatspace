import type { ReactNode } from "react";
import { useStoredFlag } from "../ui/storedFlag";
import { ExpandRow } from "./ExpandRow";
import "./agent-turn.css";

const KEY = "ms.collapseAgentCalls";

/** Whether a turn another agent started shows as one row, kept per browser. */
export function useCollapseAgentCalls() {
  return useStoredFlag(KEY);
}

/** What another sent and everything done because of it, as one closed row that opens to them. */
export function AgentTurn({ name, preview, children }: { name: string; preview?: string; children: ReactNode }) {
  return (
    <ExpandRow
      // With a preview, to tell the rows of a run apart.
      className={preview ? "ms-agent-turn ms-agent-turn-previewed" : "ms-agent-turn"}
      icon="send"
      title={preview ? `${name}: ${preview}` : name}
      label={(open) => (
        <>
          <b className="ms-xrow-name">{name}</b>
          {!open && preview && ` ${preview}`}
        </>
      )}
      // Laid out as a turn is, so what's inside looks as it does with the setting off.
      body={<div className="ms-chat-turn ms-agent-turn-body">{children}</div>}
    />
  );
}
