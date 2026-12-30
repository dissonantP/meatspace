import type { LinkedSpaceChat } from "@meatspace/shared";
import { IconButton } from "../ui/Icon";
import "../chat/chat.css";
import "./linked.css";

/** How a message that isn't in the chat there yet stands. */
const STATES: Record<Exclude<Pending["state"], "failed">, string> = {
  waiting: "Waiting for the connection",
  queued: "Queued there",
  delivered: "Delivered",
  answered: "Answered",
};
export type Pending = LinkedSpaceChat["pending"][number];

type PendingProps = { message: Pending; onRetry: () => void; onDismiss: () => void };

export function PendingSent({ message, onRetry, onDismiss }: PendingProps) {
  const { text, state, error } = message;
  return (
    <div className="ms-chat-pending" aria-busy={state !== "failed"}>
      <div className="ms-chat-user">
        <div className="ms-chat-said">{text}</div>
      </div>
      {state === "failed" ? (
        <div className="ms-chat-pending-failed" role="alert">
          <span>Not sent: {error}</span>
          <IconButton name="reset" label="Retry" className="ghost" onClick={onRetry} />
          <IconButton name="x" label="Dismiss" className="ghost" onClick={onDismiss} />
        </div>
      ) : (
        <span className="ms-linked-state">{STATES[state]}</span>
      )}
    </div>
  );
}
