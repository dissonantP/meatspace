import { HOME_SPACE_ID } from "@meatspace/shared";
import { type KeyboardEvent, useState } from "react";

/** A node of a tree listed in order, a parent before its children; `depth` is how far down it is. */
export type TreeNode = { id: string; depth: number };

/** What the list says of the tree: each node's parent, which have children, and the one top node if there's one. */
export function outline(nodes: readonly TreeNode[]) {
  const parents = new Map<string, string>();
  const branches = new Set<string>();
  const above: TreeNode[] = [];
  let tops = 0;
  for (const node of nodes) {
    while (above.length && (above.at(-1) as TreeNode).depth >= node.depth) above.pop();
    const parent = above.at(-1);
    if (parent) {
      parents.set(node.id, parent.id);
      branches.add(parent.id);
    } else tops++;
    above.push(node);
  }
  const ancestors = (id: string): string[] => {
    const parent = parents.get(id);
    return parent === undefined ? [] : [...ancestors(parent), parent];
  };
  return { parents, branches, ancestors, onlyTop: tops === 1 ? nodes[0]?.id : undefined };
}

type Choices = Readonly<Record<string, boolean>>;

/**
 * Which nodes are open and which show. A node is closed unless it was opened (`chosen`), something in `reveal`
 * is inside it, it is the only top node (a tree of one closed
 * row says nothing), or it is Home, which the spaces at the root are beside.
 */
export function viewOfTree(nodes: readonly TreeNode[], chosen: Choices, reveal: readonly string[]) {
  const tree = outline(nodes);
  const holding = new Set(reveal.flatMap(tree.ancestors));
  /** Undefined for a node with nothing inside. */
  const open = (id: string) =>
    tree.branches.has(id)
      ? (chosen[id] ?? (holding.has(id) || id === tree.onlyTop || id === HOME_SPACE_ID))
      : undefined;
  const shown = new Set<string>();
  for (const { id } of nodes) {
    const parent = tree.parents.get(id);
    if (parent === undefined || (shown.has(parent) && open(parent))) shown.add(id);
  }
  return { ...tree, open, shown };
}

function stored(key: string | undefined): Choices {
  try {
    return JSON.parse((key && localStorage.getItem(key)) || "{}") as Choices;
  } catch {
    return {};
  }
}

/**
 * A tree that starts closed (see viewOfTree). `reveal` is what's picked when the tree first has nodes, so it's in
 * view; picking later moves nothing. With a `storageKey` what the user opened and closed is remembered.
 */
export function useTree(
  nodes: readonly TreeNode[],
  { reveal = [], storageKey }: { reveal?: readonly string[]; storageKey?: string } = {},
) {
  const [state, setState] = useState(() => ({
    chosen: stored(storageKey),
    reveal: undefined as readonly string[] | undefined,
  }));
  // What's in view wins over having once been closed.
  if (!state.reveal && nodes.length) {
    const holding = new Set(reveal.flatMap(outline(nodes).ancestors));
    const chosen = Object.fromEntries(Object.entries(state.chosen).filter(([id]) => !holding.has(id)));
    setState({ chosen, reveal });
  }
  const view = viewOfTree(nodes, state.chosen, state.reveal ?? reveal);

  const choose = (ids: readonly string[], open: boolean) =>
    setState((old) => {
      const chosen = { ...old.chosen, ...Object.fromEntries(ids.map((id) => [id, open])) };
      try {
        if (storageKey) localStorage.setItem(storageKey, JSON.stringify(chosen));
      } catch {}
      return { ...old, chosen };
    });

  return {
    ...view,
    setOpen: (id: string, open: boolean) => choose([id], open),
    /** Opens everything `id` is inside. */
    show: (id: string) => choose(view.ancestors(id), true),
    /** Back to closed, but for what holds `ids`. */
    reset: (ids: readonly string[]) => setState({ chosen: {}, reveal: ids }),
  };
}

/** Right opens a closed node and Left closes an open one; true when it did. */
export function treeKey(e: KeyboardEvent, open: boolean | undefined, setOpen: (open: boolean) => void): boolean {
  if (open === undefined || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  if (e.key !== (open ? "ArrowLeft" : "ArrowRight")) return false;
  // In a text being typed the arrows move the cursor.
  if ((e.target as Element).matches("input:not([type=checkbox]), textarea")) return false;
  e.preventDefault();
  e.stopPropagation();
  setOpen(!open);
  return true;
}
