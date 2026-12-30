import type { CSSProperties } from "react";
import { Switch } from "./Field";
import { TreeCaret, TreeKeys } from "./TreeItem";
import { useTree } from "./tree";
import "./tree.css";

type Props = {
  /** In tree order. */
  items: readonly { id: string; name: string; depth: number }[];
  checked: ReadonlySet<string>;
  onChange: (id: string, on: boolean) => void;
  /** The switches to have in view when it appears. */
  reveal: readonly string[];
};

/** A switch per node of a tree: its arrow opens it, its name switches it. */
export function SwitchTree({ items, checked, onChange, reveal }: Props) {
  const tree = useTree(items, { reveal });
  return (
    <div className="ms-switch-tree">
      {items
        .filter(({ id }) => tree.shown.has(id))
        .map(({ id, name, depth }) => (
          <TreeKeys
            key={id}
            open={tree.open(id)}
            onToggle={(open) => tree.setOpen(id, open)}
            style={{ "--depth": depth } as CSSProperties}
          >
            {tree.branches.size > 0 && (
              <TreeCaret name={name} open={tree.open(id)} onToggle={(open) => tree.setOpen(id, open)} />
            )}
            <Switch label={name} checked={checked.has(id)} onChange={(on) => onChange(id, on)} />
          </TreeKeys>
        ))}
    </div>
  );
}
