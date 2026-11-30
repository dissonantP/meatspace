import { useEffect } from "react";
import { useList } from "./useList";

/** What `url` returns (see useList), read again every `everyMs` while the page is visible. */
export function usePolled<T>(url: string, parse: (body: unknown) => T, everyMs: number) {
  const { list: value, error, refresh } = useList(url, parse);
  useEffect(() => {
    const timer = setInterval(() => document.visibilityState === "visible" && void refresh(), everyMs);
    return () => clearInterval(timer);
  }, [refresh, everyMs]);
  return { value, error, refresh };
}
