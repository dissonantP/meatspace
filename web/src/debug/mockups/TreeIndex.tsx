import { useState } from "react";
import { type MockNode, tree } from "./fakeData";
import { Drill, Markers } from "./ItemView";

function TreeItems({
  nodes,
  expanded,
  toggle,
  selected,
  open,
}: {
  nodes: MockNode[];
  expanded: Set<string>;
  toggle: (id: string) => void;
  selected?: string;
  open: (n: MockNode) => void;
}) {
  return (
    <ul>
      {nodes.map((n) => (
        <li key={n.id}>
          <div className="mock-row" aria-current={selected === n.id || undefined}>
            {n.children?.length ? (
              <button type="button" className="mock-toggle" onClick={() => toggle(n.id)}>
                {expanded.has(n.id) ? "▾" : "▸"}
              </button>
            ) : (
              <span className="mock-toggle" />
            )}
            <button type="button" className="mock-link" onClick={() => open(n)}>
              {n.name}
            </button>
            <Markers node={n} />
          </div>
          {n.children?.length && expanded.has(n.id) ? (
            <TreeItems nodes={n.children} expanded={expanded} toggle={toggle} selected={selected} open={open} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Ids of the node's ancestors, so opening a node from the Contents list expands the tree to it. */
function ancestors(nodes: MockNode[], id: string, path: string[] = []): string[] | undefined {
  for (const n of nodes) {
    if (n.id === id) return path;
    const found = n.children && ancestors(n.children, id, [...path, n.id]);
    if (found) return found;
  }
}

/** Concept 1: the site opens on a navigable hierarchy of work items, like Finder or an outliner. */
export function TreeIndex() {
  const [expanded, setExpanded] = useState(() => new Set(tree.map((n) => n.id)));
  const [item, setItem] = useState<MockNode>();

  const toggle = (id: string) =>
    setExpanded((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const open = (n: MockNode) => {
    setItem(n);
    setExpanded((old) => new Set([...old, ...(ancestors(tree, n.id) ?? [])]));
  };

  return (
    <Drill
      split
      hint="Pick a node."
      item={item}
      open={open}
      close={() => setItem(undefined)}
      landing={
        <nav className="mock-index">
          <TreeItems nodes={tree} expanded={expanded} toggle={toggle} selected={item?.id} open={open} />
        </nav>
      }
    />
  );
}
