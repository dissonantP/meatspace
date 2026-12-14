import type { CSSProperties, ReactNode } from "react";
import { usePaneZoom } from "../paneZoom";
import { useDragWidth } from "../ui/useDragWidth";
import { ZoomHint } from "../ui/ZoomHint";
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
  const { panel, width, grab } = useDragWidth<HTMLElement>(nav.width, nav.setWidth, "right");
  const side = usePaneZoom("nav");
  const space = usePaneZoom("space");
  return (
    <div className="ms-nav-layout" data-nav={nav.open ? "open" : "closed"}>
      {nav.open && (
        <aside
          ref={panel}
          className={`ms-nav ${side.className}`}
          data-zoom-pane={side["data-zoom-pane"]}
          aria-label="Navigator"
          style={{ ...side.style, ...(width ? ({ "--nav-w": `${width}px` } as CSSProperties) : undefined) }}
        >
          <ZoomHint pane="nav" />
          {navigator}
          <hr className="ms-grab ms-nav-grab" aria-label="Resize the navigator" {...grab} />
        </aside>
      )}
      <div className={`ms-nav-space ${space.className}`} data-zoom-pane={space["data-zoom-pane"]} style={space.style}>
        {children}
        <ZoomHint pane="space" />
      </div>
    </div>
  );
}
