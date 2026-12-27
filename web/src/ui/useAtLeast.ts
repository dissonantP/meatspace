import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * Whether `box` is at least as wide as `probe`, an element laid out at the width that's needed, so
 * the threshold stays a token.
 */
export function useAtLeast(box: RefObject<HTMLElement | null>, probe: RefObject<HTMLElement | null>) {
  const [fits, setFits] = useState(false);
  // Before the first paint, so what depends on it doesn't flash.
  useLayoutEffect(() => {
    const [b, p] = [box.current, probe.current];
    if (!b || !p) return;
    const measure = () => setFits(b.clientWidth >= p.offsetWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(b);
    observer.observe(p);
    measure();
    return () => observer.disconnect();
  }, [box, probe]);
  return fits;
}
