import { useSyncExternalStore } from "react";

let boot: string | undefined;
let restarts = 0;
const listeners = new Set<() => void>();

/** Notes the server's boot id from a reading; true when it isn't the one seen before, i.e. the server restarted since. */
export function noteBoot(bootId: string): boolean {
  const restarted = boot !== undefined && boot !== bootId;
  boot = bootId;
  if (restarted) {
    restarts++;
    for (const l of listeners) l();
  }
  return restarted;
}

/** How many restarts this page has seen; whatever holds a connection to the server opens it again when this changes. */
export function useRestarts() {
  return useSyncExternalStore(
    (on) => {
      listeners.add(on);
      return () => void listeners.delete(on);
    },
    () => restarts,
  );
}

/** For tests: forgets what was seen. */
export function resetRestarts() {
  boot = undefined;
  restarts = 0;
}
