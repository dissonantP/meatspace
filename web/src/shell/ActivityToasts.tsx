import { useEffect } from "react";
import { IconButton } from "../ui/Icon";
import { StateIndicator } from "../ui/State";
import type { Activity } from "./activity";

/** How long a pop-up stays when nobody answers it. */
const SHOWN_MS = 12_000;

/** The most pop-ups at once, the newest; older ones wait behind them. */
const MAX_SHOWN = 3;

const WORDS = { blocked: "is blocked", crashed: "crashed", new_updates: "has new updates" } as const;
const STATES = { blocked: "blocked", crashed: "crashed", new_updates: "new" } as const;

/** Pop-ups under the top bar, at the right for news in spaces you aren't looking at; a click opens that space. */
export function ActivityToasts({
  shown,
  onOpen,
  onDismiss,
}: {
  shown: Activity[];
  onOpen: (spaceId: string) => void;
  onDismiss: (spaceId: string) => void;
}) {
  return (
    <section className="ms-toasts" aria-label="Activity" aria-live="polite">
      {shown.slice(-MAX_SHOWN).map((a) => (
        <Toast key={a.spaceId} activity={a} onOpen={onOpen} onDismiss={onDismiss} />
      ))}
    </section>
  );
}

function Toast({
  activity: a,
  onOpen,
  onDismiss,
}: {
  activity: Activity;
  onOpen: (spaceId: string) => void;
  onDismiss: (spaceId: string) => void;
}) {
  useEffect(() => {
    const timer = setTimeout(() => onDismiss(a.spaceId), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [a, onDismiss]);
  return (
    <div className="ms-toast" data-reason={a.reason}>
      <button
        type="button"
        className="ms-toast-open"
        onClick={() => {
          onOpen(a.spaceId);
          onDismiss(a.spaceId);
        }}
      >
        <StateIndicator state={STATES[a.reason]} dot />
        <span className="ms-toast-text">
          <b>{a.name}</b> {WORDS[a.reason]}
          {a.text && <span className="ms-toast-detail">: {a.text}</span>}
        </span>
      </button>
      <IconButton name="x" label={`Dismiss ${a.name}`} className="ghost" onClick={() => onDismiss(a.spaceId)} />
    </div>
  );
}
