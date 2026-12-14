import type { AnchorHTMLAttributes, MouseEvent } from "react";
import { here, href, inEmbed, isShellRoute, navigate, parse, type Route } from "./route";

/**
 * A link to a view in the App: a real address (so it opens in a new tab too), followed without a
 * reload. With `replace` it takes the current history entry's place (switching tabs, say). With `keepNav`, following it
 * leaves the navigator where it is now (its mode and root) unless the address names one.
 */
export function Link({
  to,
  replace,
  keepNav,
  onClick,
  ...rest
}: { to: Route; replace?: boolean; keepNav?: boolean } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  // In a frame, a link to the App leaves it: the whole App opens in the top window.
  if (inEmbed()) return <a href={href(to)} target="_top" {...rest} />;
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const now = keepNav ? parse(here()) : undefined;
    const nav = now && isShellRoute(now) ? now.nav : undefined;
    navigate(nav && isShellRoute(to) && !to.nav ? { ...to, nav } : to, { replace });
  };
  return <a href={href(to)} onClick={click} {...rest} />;
}
