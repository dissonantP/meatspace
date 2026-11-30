import { createContext, useContext } from "react";
import { useStoredFlag } from "../ui/storedFlag";

const KEY = "ms.showTimestamps";

/** Whether chat messages, turns and quiet lines show their time, kept per browser. */
export function useShowTimestamps() {
  return useStoredFlag(KEY);
}

/** The time of a chat item by its position (`Run.at`), or nothing while timestamps are off. */
export const TimesContext = createContext<(at: string) => string | undefined>(() => undefined);

/** An item's time, muted and small: the clock time, with the date when it isn't today. */
export function Time({ at }: { at: string }) {
  const iso = useContext(TimesContext)(at);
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
