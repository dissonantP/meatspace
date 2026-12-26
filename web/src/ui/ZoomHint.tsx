import { useEffect, useState } from "react";
import { onZoomed, type PaneId, paneZoom } from "../paneZoom";
import "./zoom-hint.css";

const NAMES: Record<PaneId, string> = { frame: "Menus and tabs", content: "Content" };

/** A brief note, in the App's corner, of which text Ctrl/Cmd + − 0 just resized and its new size. */
export function ZoomHint() {
  const [shown, setShown] = useState<string>();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const off = onZoomed((pane) => {
      setShown(`${NAMES[pane]} ${Math.round(paneZoom(pane) * 100)}%`);
      clearTimeout(timer);
      timer = setTimeout(() => setShown(undefined), 1200);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);
  return shown === undefined ? null : <output className="ms-zoom-hint">{shown}</output>;
}
