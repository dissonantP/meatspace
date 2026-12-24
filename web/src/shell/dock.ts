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
 * The pinned spaces in the dock (`ids`, kept per browser), the one tab that previews, and the open space, which the URL names.
 * `routeTo` is where opening a space goes (the navigator follows it).
 * Opening a space that isn't pinned shows it in the one preview tab, which the next such space replaces; `pin` keeps it.
 * Closing the open tab opens its neighbour, or nothing. Once the spaces have loaded, only ids that name one count
 * (a deleted space or a bad URL drops out).
 */
export function useDock(route: Route, spaces: Spaces, routeTo: (id?: string) => Route) {
  const open = route.view === "space" ? route.space : undefined;
  const [all, setIds] = useState(saved);
  const ids = useMemo(() => (spaces.spaces ? all.filter((id) => spaces.space(id)) : all), [all, spaces]);

  const [previewId, setPreview] = useState<string>();
  useEffect(() => {
    if (open && !all.includes(open)) setPreview(open);
  }, [open, all]);
  const preview =
    previewId && !ids.includes(previewId) && (!spaces.spaces || spaces.space(previewId)) ? previewId : undefined;
  /** The tabs in the bar: the pinned ones, then the preview. */
  const tabs = preview ? [...ids, preview] : ids;
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(ids));
    } catch {}
  }, [ids]);

  const openSpace = useCallback((id: string) => navigate(routeTo(id)), [routeTo]);
  /** Keeps a space as a tab; the preview tab turns into a pinned one. */
  const pin = useCallback((id: string) => {
    setIds((d) => withSpace(d, id));
    setPreview((p) => (p === id ? undefined : p));
  }, []);
  const close = useCallback(
    (id: string) => {
      const drop = () => {
        setIds((d) => d.filter((x) => x !== id));
        setPreview((p) => (p === id ? undefined : p));
      };
      // The tab goes once you're off its space, which unsaved work there can stop.
      if (id === open) navigate(routeTo(nextAfterClose(tabs, id)), { replace: true, onArrive: drop });
      else drop();
    },
    [tabs, open, routeTo],
  );
  /** Closes every tab but `id`, which opens if it wasn't. */
  const closeOthers = useCallback(
    (id: string) => {
      const keepOne = () => {
        const pinned = ids.includes(id);
        setIds(pinned ? [id] : []);
        setPreview(pinned ? undefined : id);
      };
      if (id !== open) navigate(routeTo(id), { replace: true, onArrive: keepOne });
      else keepOne();
    },
    [ids, open, routeTo],
  );
  return { open, ids, preview, tabs, openSpace, pin, close, closeOthers };
}
export type Dock = ReturnType<typeof useDock>;
