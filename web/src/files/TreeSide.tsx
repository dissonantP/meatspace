import { type CSSProperties, type ReactNode, useCallback, useState } from "react";
import { IconButton } from "../ui/Icon";
import { useDragSize } from "../ui/useDragSize";

const WIDTH_KEY = "meatspace.filesTreeWidth";
const COLLAPSED_KEY = "meatspace.filesTreeCollapsed";

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: it just isn't remembered.
  }
};

/**
 * The column the Files tab's tree sits in beside the page: resizable by dragging its edge and
 * collapsible to a thin rail, both remembered. `children` gets the collapse button, to put in the
 * tree's head. `alone` is when the tree is all there is (no page beside it): it then neither
 * resizes nor collapses. Where the tree and the page take turns (narrow), CSS ignores both.
 */
export function TreeSide({
  alone,
  className,
  children,
}: {
  alone?: boolean;
  className?: string;
  children: (collapse: ReactNode) => ReactNode;
}) {
  const [saved, setSaved] = useState(() => Number(read(WIDTH_KEY)) || undefined);
  const [collapsed, setCollapsed] = useState(() => read(COLLAPSED_KEY) === "true");
  const save = useCallback((w: number) => {
    setSaved(w);
    write(WIDTH_KEY, String(w));
  }, []);
  const { panel, size: width, grab } = useDragSize<HTMLDivElement>(saved, save, "right");
  const collapse = (to: boolean) => {
    setCollapsed(to);
    write(COLLAPSED_KEY, String(to));
  };
  const hidden = collapsed && !alone;
  return (
    <>
      <div
        ref={panel}
        className={className ? `ms-docs-side ${className}` : "ms-docs-side"}
        data-collapsed={hidden || undefined}
        style={width ? ({ "--docs-tree-w": `${width}px` } as CSSProperties) : undefined}
      >
        {children(
          alone ? null : (
            <IconButton tip name="spaces" label="Hide the tree" className="ghost" onClick={() => collapse(true)} />
          ),
        )}
        {!alone && <hr className="ms-grab ms-docs-grab" aria-label="Resize the tree" {...grab} />}
      </div>
      {hidden && (
        <div className="ms-docs-rail">
          <IconButton name="spaces" label="Show the tree" className="ghost" onClick={() => collapse(false)} />
        </div>
      )}
    </>
  );
}
