import type { KeyboardEvent } from "react";
import type { Space, Spaces } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { IconButton } from "../ui/Icon";
import type { Expansion } from "./expansion";
import { SpaceRow } from "./SpaceRow";

type Shown = { space: Space; depth: number; hasChildren: boolean };

/** The spaces the tree shows, in order, each with its depth and whether it has subspaces. */
function visible(data: Spaces, expanded: ReadonlySet<string>, s: Space, depth = 0): Shown[] {
  const children = data.childrenOf(s.id);
  const below = expanded.has(s.id) ? children.flatMap((c) => visible(data, expanded, c, depth + 1)) : [];
  return [{ space: s, depth, hasChildren: children.length > 0 }, ...below];
}

/**
 * Folders mode: the whole tree from Home as an outline, a chevron expanding a space's subspaces in place.
 * Up and Down move between rows, Right expands (or goes to the first subspace), Left collapses (or goes to the parent).
 */
export function FolderTree({
  data,
  home,
  open,
  expansion: { expanded, setOpen },
  openSpace,
  menuFor,
}: {
  data: Spaces;
  home: Space;
  open?: string;
  expansion: Expansion;
  openSpace: (s: Space) => void;
  menuFor: SpaceActions["menuFor"];
}) {
  const rows = visible(data, expanded, home);
  const isOpen = (r: Shown) => r.hasChildren && expanded.has(r.space.id);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>(".ms-row-open")];
    const at = buttons.indexOf(e.target as HTMLElement);
    const r = rows[at];
    if (!r) return;
    // Right on a closed space expands it, Left on an open one collapses it.
    if ((e.key === "ArrowRight" && r.hasChildren && !isOpen(r)) || (e.key === "ArrowLeft" && isOpen(r))) {
      e.preventDefault();
      setOpen(r.space.id, e.key === "ArrowRight");
      return;
    }
    const to = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: buttons.length - 1,
      ArrowRight: r.hasChildren ? at + 1 : at,
      ArrowLeft: rows.findIndex((p) => p.space.id === r.space.parent),
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    buttons[to]?.focus();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys move focus between the rows' own buttons.
    <div className="ms-nav-list ms-nav-guides" onKeyDown={onKeyDown}>
      {rows.map((r) => (
        <SpaceRow
          key={r.space.id}
          space={r.space}
          depth={r.depth}
          open={open}
          openSpace={openSpace}
          menuFor={menuFor}
          chevron={
            r.hasChildren && (
              <IconButton
                name={isOpen(r) ? "down" : "right"}
                label={`${isOpen(r) ? "Collapse" : "Expand"} ${r.space.name}`}
                aria-expanded={isOpen(r)}
                className="ghost"
                tabIndex={-1}
                onClick={() => setOpen(r.space.id, !isOpen(r))}
              />
            )
          }
        />
      ))}
    </div>
  );
}
