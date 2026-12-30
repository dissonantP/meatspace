import type { HTMLAttributes } from "react";
import { IconButton } from "./Icon";
import { treeKey } from "./tree";

type Props = {
  /** Undefined for a node with nothing inside. */
  open: boolean | undefined;
  onToggle: (open: boolean) => void;
};

/** The arrow that opens and closes a node named `name`; a leaf keeps its slot. */
export function TreeCaret({ name, open, onToggle, tabIndex }: Props & { name: string; tabIndex?: number }) {
  if (open === undefined) return <span className="ms-icon" />;
  return (
    <IconButton
      name={open ? "down" : "right"}
      label={`${open ? "Collapse" : "Expand"} ${name}`}
      aria-expanded={open}
      className="ghost"
      tabIndex={tabIndex}
      onClick={() => onToggle(!open)}
    />
  );
}

/** A node's row, where Left and Right close and open it. */
export function TreeKeys({ open, onToggle, ...div }: Props & Omit<HTMLAttributes<HTMLDivElement>, "onToggle">) {
  // biome-ignore lint/a11y/noStaticElementInteractions: the keys come from the row's own buttons and boxes.
  return <div {...div} onKeyDown={(e) => treeKey(e, open, onToggle)} />;
}
