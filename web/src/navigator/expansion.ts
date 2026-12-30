import { HOME_SPACE_ID } from "@meatspace/shared";
import { useCallback, useState } from "react";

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
 * Which spaces Folders mode shows expanded, remembered; at first Home. Only the user's own expanding and collapsing
 * changes it: opening a space never expands the spaces above it.
 */
export function useExpanded() {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => savedExpanded() ?? new Set([HOME_SPACE_ID]));
  const update = useCallback((next: (old: ReadonlySet<string>) => ReadonlySet<string>) => {
    setExpanded((old) => {
      const now = next(old);
      if (now === old) return old;
      try {
        localStorage.setItem(EXPANDED_KEY, JSON.stringify([...now]));
      } catch {}
      return now;
    });
  }, []);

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
