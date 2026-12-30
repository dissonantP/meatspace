import type { Need } from "@meatspace/shared";
import { type ReactNode, useEffect } from "react";
import { Icon, IconButton } from "../ui/Icon";
import { StateIndicator } from "../ui/State";
import type { Activity } from "./activity";

/** How long a pop-up stays when nobody answers it. */
const SHOWN_MS = 12_000;

/** The most pop-ups at once, the newest; older ones wait behind them. */
const MAX_SHOWN = 3;

const WORDS = { blocked: "is blocked", crashed: "crashed", new_updates: "has new updates" } as const;
const STATES = { blocked: "blocked", crashed: "crashed", new_updates: "new" } as const;

/**
 * What's new on the list of what needs you, in a row of its own under the top bar: it stays until it's closed, so it
 * takes room rather than cover anything. One for all that's new: it says the first and how many more.
 */
export function NeedsPopup({
  shown,
  open,
  dismiss,
}: {
  shown: Need[];
  open: (id?: string) => void;
  dismiss: (id: string) => void;
}) {
  const [first, ...more] = shown;
  const dismissAll = () => {
    for (const n of shown) dismiss(n.id);
  };
  return (
    <section className="ms-needs-popup" aria-label="Needs you" aria-live="polite">
      {first && (
        <Toast
          reason="needs"
          name={first.title}
          mark={<Icon name="alert" />}
          onOpen={() => {
            open(more.length ? undefined : first.id);
            dismissAll();
          }}
          onDismiss={dismissAll}
        >
          {first.title}
          {more.length > 0 && <span className="ms-toast-detail"> · and {more.length} more</span>}
        </Toast>
      )}
    </section>
  );
}

/** Pop-ups over the page under the top bar, at the right, for news in spaces you aren't looking at; a click opens it. */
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
        <SpaceToast key={a.spaceId} activity={a} onOpen={onOpen} onDismiss={onDismiss} />
      ))}
    </section>
  );
}

/** A space's news, which goes by itself after a while. */
function SpaceToast({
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
    <Toast
      reason={a.reason}
      name={a.name}
      mark={<StateIndicator state={STATES[a.reason]} dot />}
      onOpen={() => {
        onOpen(a.spaceId);
        onDismiss(a.spaceId);
      }}
      onDismiss={() => onDismiss(a.spaceId)}
    >
      <b>{a.name}</b> {WORDS[a.reason]}
      {a.text && <span className="ms-toast-detail">: {a.text}</span>}
    </Toast>
  );
}

function Toast({
  reason,
  name,
  mark,
  onOpen,
  onDismiss,
  children,
}: {
  reason: string;
  name: string;
  mark: ReactNode;
  onOpen: () => void;
  onDismiss: () => void;
  children: ReactNode;
}) {
  return (
    <div className="ms-toast" data-reason={reason}>
      <button type="button" className="ms-toast-open" onClick={onOpen}>
        {mark}
        <span className="ms-toast-text">{children}</span>
      </button>
      <IconButton name="x" label={`Dismiss ${name}`} className="ghost" onClick={onDismiss} />
    </div>
  );
}
