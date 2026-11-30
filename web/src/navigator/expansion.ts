import { HOME_SPACE_ID } from "@meatspace/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Spaces } from "../spaces/spaces";

const EXPANDED_KEY = "meatspace.navigatorExpanded";

/** The spaces you expanded in Folders mode, or undefined if you never have. */
function savedExpanded(): ReadonlySet<string> | undefined {
  try {
    const saved = localStorage.getItem(EXPANDED_KEY);
    if (saved) return new Set(JSON.parse(saved) as string[]);
  } catch {}
  return undefined;
}

/**
 * Which spaces Folders mode shows expanded, remembered; at first Home. Opening another space (from the dock, the
 * search or a link), or the App opening on one before you've expanded anything, expands the spaces above it.
 */
export function useExpanded(spaces: Spaces, opened?: string) {
  const [saved] = useState(savedExpanded);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => saved ?? new Set([HOME_SPACE_ID]));
  const update = useCallback((next: (old: ReadonlySet<string>) => ReadonlySet<string>) => {
    setExpanded((old) => {
      const now = next(old);
      // Saved here rather than in an effect, so Home's default isn't saved before a first visit's reveal.
      if (now === old) return old;
      try {
        localStorage.setItem(EXPANDED_KEY, JSON.stringify([...now]));
      } catch {}
      return now;
    });
  }, []);

  // Once you've expanded or collapsed anything, not the space the App opened on, so a reload keeps what you collapsed.
  const revealed = useRef(saved && opened);
  useEffect(() => {
    const s = spaces.space(opened);
    if (!s || revealed.current === opened) return;
    revealed.current = opened;
    const above = spaces.ancestorsOf(s).map((a) => a.id);
    update((old) => (above.every((id) => old.has(id)) ? old : new Set([...old, ...above])));
  }, [opened, spaces, update]);

  const setOpen = useCallback(
    (id: string, open: boolean) =>
      update((old) => {
        if (old.has(id) === open) return old;
        const now = new Set(old);
        if (open) now.add(id);
        else now.delete(id);
        return now;
      }),
    [update],
  );
  return { expanded, setOpen };
}

export type Expansion = ReturnType<typeof useExpanded>;
