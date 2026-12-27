import type { CSSProperties, ReactNode } from "react";
import { useDragSize } from "../ui/useDragSize";
import type { NavigatorState } from "./useNavigator";
import "./navigator.css";

/**
 * The navigator left of the space view, resizable by dragging its edge. On a phone, whichever of
 * the two is showing takes the whole screen; the space view stays mounted while hidden.
 */
export function NavigatorLayout({
  nav,
  navigator,
  children,
}: {
  nav: Pick<NavigatorState, "open" | "width" | "setWidth">;
  navigator: ReactNode;
  children: ReactNode;
}) {
  const { panel, size: width, grab } = useDragSize<HTMLElement>(nav.width, nav.setWidth, "right");
  return (
    <div className="ms-nav-layout" data-nav={nav.open ? "open" : "closed"}>
      {nav.open && (
        <aside
          ref={panel}
          className="ms-nav"
          aria-label="Navigator"
          style={width ? ({ "--nav-w": `${width}px` } as CSSProperties) : undefined}
        >
          {navigator}
          <hr className="ms-grab ms-nav-grab" aria-label="Resize the navigator" {...grab} />
        </aside>
      )}
      <div className="ms-nav-space">{children}</div>
    </div>
  );
}
