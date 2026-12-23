import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "./api";

/** What `url` returns, read by `parse`: undefined until it loads, with the error if it fails, and `refresh`. */
export function useList<T>(url: string, parse: (body: unknown) => T) {
  const [list, setList] = useState<T>();
  const [error, setError] = useState<string>();
  const refresh = useCallback(() => {
    return api(url)
      .then((res) => res.json())
      .then((body) => {
        const got = parse(body);
        setList(got);
        // Cleared only by a read that works, so a failing poll's error doesn't blink.
        setError(undefined);
        return got;
      })
      .catch((e) => {
        setError(errorText(e));
        return undefined;
      });
  }, [url, parse]);
  useEffect(() => void refresh(), [refresh]);
  return { list, error, refresh };
}
