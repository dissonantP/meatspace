import { useCallback, useState } from "react";
import { useStoredFlag } from "../ui/storedFlag";

const TAB_KEY = "meatspace.sideTab";
const WIDTH_KEY = "meatspace.sideWidth";
const SPACE_KEY = "meatspace.sideSpace";
const CLOSED_KEY = "meatspace.sideClosed";

function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: it just isn't remembered.
  }
}

/** Which tab the pane beside the chat shows, the width it was dragged to, the space it is on and whether it is closed, kept per browser. */
export function useSide<T extends string>(tabs: readonly T[], fallback: T) {
  const [tab, setTabState] = useState<T>(() => tabs.find((t) => t === load(TAB_KEY)) ?? fallback);
  const [width, setWidthState] = useState(() => Number(load(WIDTH_KEY)) || undefined);
  const setTab = useCallback((t: T) => {
    setTabState(t);
    store(TAB_KEY, t);
  }, []);
  const setWidth = useCallback((w: number) => {
    setWidthState(w);
    store(WIDTH_KEY, String(w));
  }, []);
  const [space, setSpaceState] = useState(() => load(SPACE_KEY) ?? undefined);
  const setSpace = useCallback((id: string | undefined) => {
    setSpaceState(id);
    store(SPACE_KEY, id ?? "");
  }, []);
  const [closed, setClosed] = useStoredFlag(CLOSED_KEY);
  return { tab, setTab, width, setWidth, space: space || undefined, setSpace, closed, setClosed };
}
