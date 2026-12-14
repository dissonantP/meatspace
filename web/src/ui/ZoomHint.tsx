import { useEffect, useState } from "react";
import { onZoomed, type PaneId, paneZoom } from "../paneZoom";
import "./zoom-hint.css";

/** A brief note of a pane's new size in the corner of the pane, shown after Ctrl/Cmd + − 0 resize it. */
export function ZoomHint({ pane }: { pane: PaneId }) {
  const [shown, setShown] = useState<number>();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const off = onZoomed((p) => {
      if (p !== pane) return;
      setShown(paneZoom(pane));
      clearTimeout(timer);
      timer = setTimeout(() => setShown(undefined), 1200);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [pane]);
  return shown === undefined ? null : <output className="ms-zoom-hint">{Math.round(shown * 100)}%</output>;
}
