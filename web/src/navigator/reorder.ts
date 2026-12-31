// Where a space lands when it's dropped between rows of the tree, or moved among its siblings from the keyboard.
import { HOME_SPACE_ID } from "@meatspace/shared";
import type { Space, Spaces } from "../spaces/spaces";
import { sameMachine } from "./machines";

/** A new parent (null: the root) and a place among its children, counted without the space that moves. */
export type Place = { parent: string | null; index: number };

/** The top or bottom quarter of a row is the gap beside it; the middle is the row itself. */
export function edgeAt({ top, height }: { top: number; height: number }, y: number) {
  return y < top + height / 4 ? "before" : y > top + (height * 3) / 4 ? "after" : undefined;
}

function siblingsOf(data: Spaces, parent: string | undefined): Space[] {
  if (parent) return data.childrenOf(parent);
  return (data.spaces ?? []).filter((s) => !s.parent && s.id !== HOME_SPACE_ID);
}

/**
 * Where `moving` goes when dropped on the `edge` of `to`'s row, if it can go there. `first` is the row shown first under
 * an open `to`: its bottom edge is the gap above that one. A row at the top of a machine's part under a parent elsewhere
 * is only re-ordered against that parent's other children: a drop mustn't hand a space to a parent that isn't in view.
 * That gap answers null: a drop there does nothing, rather than nest in the row.
 */
export function placeBeside(
  data: Spaces,
  moving: Space,
  to: Space,
  edge: "before" | "after",
  first?: Space,
): (Place & { beside: Space; edge: "before" | "after" }) | null | undefined {
  if (edge === "after" && first) return placeBeside(data, moving, first, "before");
  if (to.id === moving.id || to.id === HOME_SPACE_ID || !sameMachine(moving, to)) return;
  const parent = data.space(to.parent);
  if (parent && !sameMachine(parent, to) && moving.parent !== to.parent) return null;
  if (parent && (parent.id === moving.id || data.ancestorsOf(parent).some((a) => a.id === moving.id))) return;
  const siblings = siblingsOf(data, to.parent).filter((s) => s.id !== moving.id);
  const index = siblings.findIndex((s) => s.id === to.id) + (edge === "after" ? 1 : 0);
  return { parent: to.parent ?? null, index, beside: to, edge };
}

/** Where one step up or down among the siblings shown (`onScreen`) beside it takes `s`, if there is one that way. */
export function stepped(data: Spaces, s: Space, step: -1 | 1, onScreen: (id: string) => boolean): Place | undefined {
  if (s.id === HOME_SPACE_ID) return;
  const siblings = siblingsOf(data, s.parent);
  const shown = siblings.filter((x) => sameMachine(x, s) && onScreen(x.id));
  const over = shown[shown.indexOf(shown.find((x) => x.id === s.id) as Space) + step];
  if (!over) return;
  const rest = siblings.filter((x) => x.id !== s.id);
  return { parent: s.parent ?? null, index: rest.indexOf(over) + (step > 0 ? 1 : 0) };
}
