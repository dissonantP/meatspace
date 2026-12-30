import { useEffect, useRef } from "react";

/** Opens what the page's address names, once it's there to open; closed, it stays closed. */
export function useLinkedItem<T>(item: string | undefined, found: T | undefined, open: (found: T) => void) {
  const opened = useRef<string>(undefined);
  useEffect(() => {
    if (item === undefined || found === undefined || opened.current === item) return;
    opened.current = item;
    open(found);
  });
}
