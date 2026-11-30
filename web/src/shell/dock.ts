import { useCallback, useEffect, useMemo, useState } from "react";
import { navigate, type Route } from "../route";
import type { Spaces } from "../spaces/spaces";

const KEY = "meatspace.dock";

function saved(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** The dock with `id` in it: added at the end if it isn't there yet. */
export const withSpace = (ids: string[], id: string) => (ids.includes(id) ? ids : [...ids, id]);

/** The space that takes a closed one's place when it was open: the next one along, else the one before. */
export const nextAfterClose = (ids: string[], id: string) => {
  const i = ids.indexOf(id);
  return ids[i + 1] ?? ids[i - 1];
};

/**
 * The open spaces in the dock, kept per browser, and the one that's open, which the URL names.
 * `routeTo` is where opening a space goes (the navigator follows it).
 * Opening a space adds it; closing the open one opens its neighbour, or nothing. Once the spaces
 * have loaded, only ids that name one count (a deleted space or a bad URL drops out).
 */
export function useDock(route: Route, spaces: Spaces, routeTo: (id?: string) => Route) {
  const open = route.view === "space" ? route.space : undefined;
  const [all, setIds] = useState(saved);
  const ids = useMemo(() => (spaces.spaces ? all.filter((id) => spaces.space(id)) : all), [all, spaces]);

  useEffect(() => {
    if (open) setIds((d) => withSpace(d, open));
  }, [open]);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(ids));
    } catch {}
  }, [ids]);

  const openSpace = useCallback((id: string) => navigate(routeTo(id)), [routeTo]);
  const close = useCallback(
    (id: string) => {
      if (id === open) navigate(routeTo(nextAfterClose(ids, id)), { replace: true });
      setIds(ids.filter((x) => x !== id));
    },
    [ids, open, routeTo],
  );
  /** Closes every tab but `id`, which opens if it wasn't. */
  const closeOthers = useCallback(
    (id: string) => {
      if (id !== open) navigate(routeTo(id), { replace: true });
      setIds([id]);
    },
    [open, routeTo],
  );
  return { open, ids, openSpace, close, closeOthers };
}
export type Dock = ReturnType<typeof useDock>;
