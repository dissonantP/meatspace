import type { LinkedSpaceChat } from "@meatspace/shared";
import { NotSent } from "../chat/NotSent";
import { Said } from "./Said";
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
      <Said text={text} />
      {state === "failed" ? (
        <NotSent error={error} onRetry={onRetry} onDismiss={onDismiss} />
      ) : (
        <span className="ms-linked-state">{STATES[state]}</span>
      )}
    </div>
  );
}
