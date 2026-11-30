import { useCallback, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();

/** An on/off setting kept per browser in localStorage as "1" or "0". Every user of the key follows a change at once. */
export function useStoredFlag(key: string) {
  const subscribe = useCallback(
    (notify: () => void) => {
      const onStorage = (e: StorageEvent) => e.key === key && notify();
      listeners.add(notify);
      addEventListener("storage", onStorage);
      return () => {
        listeners.delete(notify);
        removeEventListener("storage", onStorage);
      };
    },
    [key],
  );
  const flag = useSyncExternalStore(subscribe, () => localStorage.getItem(key) === "1");
  const set = useCallback(
    (on: boolean) => {
      localStorage.setItem(key, on ? "1" : "0");
      for (const notify of listeners) notify();
    },
    [key],
  );
  return [flag, set] as const;
}
