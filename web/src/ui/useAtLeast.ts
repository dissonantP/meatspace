import { type RefObject, useEffect, useState } from "react";

/**
 * Whether `box` is at least as wide as `probe`, an element laid out at the width that's needed, so
 * the threshold stays a token.
 */
export function useAtLeast(box: RefObject<HTMLElement | null>, probe: RefObject<HTMLElement | null>) {
  const [fits, setFits] = useState(false);
  useEffect(() => {
    const [b, p] = [box.current, probe.current];
    if (!b || !p) return;
    const measure = () => setFits(b.clientWidth >= p.offsetWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(b);
    observer.observe(p);
    return () => observer.disconnect();
  }, [box, probe]);
  return fits;
}
