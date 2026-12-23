import type { ReactNode } from "react";
import { Icon } from "../ui/Icon";
import { useStoredFlag } from "../ui/storedFlag";
import { ExpandRow } from "./ExpandRow";
import { Time } from "./timestamps";
import "./tool-group.css";

const KEY = "ms.collapseToolCalls";

/** Whether runs of tool calls show as one row, kept per browser. */
export function useCollapseToolCalls() {
  return useStoredFlag(KEY);
}

/** Everything a turn did before its answer as one row, "N steps", that opens to the steps themselves. */
export function ToolGroup({
  count,
  muted,
  at,
  children,
}: {
  count: number;
  /** Whether a flagged reply is among the steps. */
  muted?: boolean;
  at?: string;
  children: ReactNode;
}) {
  return (
    <ExpandRow
      className="ms-tool-group"
      icon="tool"
      actions={
        <>
          {muted && <Icon name="mute" label="Has muted messages" />}
          {at && <Time at={at} />}
        </>
      }
      label={
        <b className="ms-xrow-name">
          {count} {count === 1 ? "step" : "steps"}
        </b>
      }
      body={children}
    />
  );
}
