import { useStoredFlag } from "../ui/storedFlag";

const KEY = "ms.showTimestamps";

/** Whether each turn of a chat shows when it began, kept per browser. */
export function useShowTimestamps() {
  return useStoredFlag(KEY);
}

/** When a turn began, muted and small: the clock time, with the date when it isn't today. */
export function Time({ at: iso }: { at?: string }) {
  if (!iso) return null;
  const d = new Date(iso);
  const today = d.toDateString() === new Date().toDateString();
  return (
    <time className="ms-time" dateTime={iso} title={d.toLocaleString()}>
      {today
        ? d.toLocaleTimeString([], { timeStyle: "short" })
        : d.toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
    </time>
  );
}

/** The same line, empty, over a message whose turn has no time yet. */
export function TimeSpace() {
  return (
    <div className="ms-time" aria-hidden>
      &nbsp;
    </div>
  );
}
