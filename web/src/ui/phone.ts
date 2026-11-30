import { useSyncExternalStore } from "react";

/** Where the navigator and the open space each take the whole screen; the same width as the CSS's phone queries. */
const PHONE = "(max-width: 700px)";

export const isPhone = () => matchMedia(PHONE).matches;

/** Whether the screen is phone-sized now, following resizes. */
export function usePhone(): boolean {
  return useSyncExternalStore((change) => {
    const query = matchMedia(PHONE);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, isPhone);
}
