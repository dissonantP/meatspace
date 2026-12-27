import type { RequestEnd, RequestStatus } from "@meatspace/shared";
import { Glyph } from "../ui/Icon";
import { StateIndicator } from "../ui/State";
import "./status-mark.css";

/** How a task stands, as a mark beside the words that say it. */
export function StatusMark({ status, end }: { status: RequestStatus; end?: RequestEnd | undefined }) {
  return (
    <span className="ms-mark" data-status={status} aria-hidden="true">
      {status === "running" ? (
        <StateIndicator state="working" dot />
      ) : status === "queued" ? (
        <Glyph name="queued" />
      ) : status === "sleeping" ? (
        <Glyph name="moon" />
      ) : status === "done" ? (
        <Glyph name={end ? "slash" : "check"} />
      ) : (
        <span className="ms-mark-box" />
      )}
    </span>
  );
}
