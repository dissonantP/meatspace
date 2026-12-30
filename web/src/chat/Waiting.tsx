import type { acp } from "@meatspace/shared";
import { useState } from "react";
import type { Space } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { StateIndicator } from "../ui/State";
import { ExpandRow } from "./ExpandRow";
import { useSayCall } from "./MeatspaceCallView";
import { type MeatspaceCall, meatspaceCall } from "./meatspaceCall";
import { contextOf, PermissionCard } from "./PermissionCard";
import { QuestionCard } from "./QuestionCard";
import "./waiting.css";

type Blocked = Space & { waiting: NonNullable<Space["waiting"]> };

/** Whether a space waits on you, with the request it waits on. */
export const isBlocked = (s: Space | undefined): s is Blocked => s?.state === "blocked" && !!s.waiting;

/** What a blocked space asks, in a line: the question, or what the tool call does, as `sayCall` puts Meatspace's own. */
export const askedOf = ({ waiting }: Blocked, sayCall: (call: MeatspaceCall) => string) => {
  if (waiting.kind === "question") return waiting.message;
  const call = meatspaceCall(waiting.toolCall, waiting.addressee);
  return call ? sayCall(call) : (contextOf(waiting).description ?? waiting.toolCall.title ?? "a permission");
};

/** The card a blocked space's request is answered on, away from its chat: the permission or the question. */
export function WaitingCard({ space }: { space: Blocked }) {
  const { waiting } = space;
  return waiting.kind === "question" ? (
    <QuestionCard key={waiting.requestId} spaceId={space.id} question={waiting} />
  ) : (
    <PermissionCard
      key={waiting.requestId}
      spaceId={space.id}
      permission={waiting}
      asked={{ by: space.name, since: space.waitingSince ?? new Date().toISOString() }}
      tool={{ kind: "tool_call", toolCall: waiting.toolCall as acp.ToolCall }}
    />
  );
}

const DISMISSED = "ms-dismissed-requests";
const dismissedIds = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(DISMISSED) ?? "[]") as string[];
  } catch {
    return [];
  }
};

/**
 * A space's subspaces blocked on you, over its composer: live state, like its queue, not history. A row you
 * dismiss leaves the strip (on this device) but its request still waits in the subspace's own chat.
 */
export function BlockedChildren({ spaces }: { spaces: Blocked[] }) {
  const [dismissed, setDismissed] = useState(dismissedIds);
  const shown = spaces.filter((s) => !dismissed.includes(s.waiting.requestId));
  if (!shown.length) return null;
  const dismiss = (requestId: string) => {
    // Only those still waiting are kept, so the list doesn't grow for ever.
    const next = [...dismissed.filter((id) => spaces.some((s) => s.waiting.requestId === id)), requestId];
    localStorage.setItem(DISMISSED, JSON.stringify(next));
    setDismissed(next);
  };
  return (
    <section className="ms-blocked" aria-label="Blocked subspaces">
      {shown.map((s) => (
        <BlockedRow key={s.id} space={s} onDismiss={() => dismiss(s.waiting.requestId)} />
      ))}
    </section>
  );
}

/** A blocked subspace in its parent's chat: its state, name and what it asks, opening to the card to answer it. */
export function BlockedRow({ space, onDismiss }: { space: Blocked; onDismiss?: () => void }) {
  const asked = askedOf(space, useSayCall());
  return (
    <ExpandRow
      className="ms-blocked-row"
      icon={
        <span className="ms-icon">
          <StateIndicator state="blocked" dot />
        </span>
      }
      title={asked}
      actions={
        onDismiss && (
          <IconButton
            name="x"
            label="Dismiss: it stays in the space's own chat"
            className="ghost"
            onClick={onDismiss}
          />
        )
      }
      label={(open) => (
        <>
          <b className="ms-xrow-name">{space.name}</b>
          {!open && ` ${asked}`}
        </>
      )}
      body={<WaitingCard space={space} />}
    />
  );
}
