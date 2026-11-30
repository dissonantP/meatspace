import { useCallback, useEffect, useState } from "react";

/**
 * Whether the docs tree and the open page take turns rather than sit side by side: the CSS decides by
 * the width the Files tab has (a container query in files.css sets `--docs-narrow: 1`), and this
 * follows it. Give the ref to the element the query styles.
 */
export function useNarrow() {
  const [el, setEl] = useState<HTMLElement | null>(null);
  // Unknown until it's measured.
  const [narrow, setNarrow] = useState<boolean>();
  useEffect(() => {
    const container = el?.parentElement;
    if (!el || !container) return;
    const read = () => setNarrow(getComputedStyle(el).getPropertyValue("--docs-narrow").trim() === "1");
    const observer = new ResizeObserver(read);
    observer.observe(container);
    return () => observer.disconnect();
  }, [el]);
  return { ref: useCallback((node: HTMLElement | null) => setEl(node), []), narrow };
}
