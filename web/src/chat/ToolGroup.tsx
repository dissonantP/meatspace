import type { ReactNode } from "react";
import { useStoredFlag } from "../ui/storedFlag";
import { ExpandRow } from "./ExpandRow";
import "./tool-group.css";

const KEY = "ms.collapseToolCalls";

/** Whether runs of tool calls show as one row, kept per browser. */
export function useCollapseToolCalls() {
  return useStoredFlag(KEY);
}

/** A stretch of a turn's steps as one row, "N steps", that opens to them. */
export function ToolGroup({ count, children }: { count: number; children: ReactNode }) {
  return (
    <ExpandRow
      className="ms-tool-group"
      icon="tool"
      label={
        <b className="ms-xrow-name">
          {count} {count === 1 ? "step" : "steps"}
        </b>
      }
      body={children}
    />
  );
}
