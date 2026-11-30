import { useEffect } from "react";
import { navigate, type Route } from "../route";

const KEY = "meatspace.spaceTabs";

function load(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/**
 * Each space's last tab, kept per browser. A link to a tab opens it and is remembered; a link to a space
 * with no tab (the sidebar, search, the dock) goes back to the tab it was last on.
 */
export function useSpaceTabs(route: Route) {
  const space = route.view === "space" ? route.space : undefined;
  const tab = route.view === "space" ? route.tab : undefined;
  useEffect(() => {
    if (!space) return;
    const saved = load();
    if (tab) {
      if (saved[space] === tab) return;
      try {
        localStorage.setItem(KEY, JSON.stringify({ ...saved, [space]: tab }));
      } catch {}
    } else if (saved[space] && route.view === "space") {
      navigate({ ...route, tab: saved[space] }, { replace: true });
    }
  }, [space, tab, route]);
}
