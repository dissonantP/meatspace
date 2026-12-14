import type { KeyboardEvent } from "react";
import type { Space, Spaces } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { IconButton } from "../ui/Icon";
import { EmptyState } from "../ui/StatePatterns";
import type { Expansion } from "./expansion";
import { isFiltering, type NavFilter, shownBy } from "./filter";
import { type Line, SpaceRow } from "./SpaceRow";

const isWorking = (s: Space) => s.state === "working" || s.state === "restarting";

/** Whether any descendant of `s`, at any depth, is working or restarting. */
function childrenWorking(data: Spaces, s: Space): boolean {
  return data.childrenOf(s.id).some((c) => isWorking(c) || childrenWorking(data, c));
}

type Shown = { space: Space; depth: number; hasChildren: boolean; lines: Line[] };

/**
 * The spaces the tree shows, in order, each with its depth, whether it has subspaces and its connector lines. With
 * `keep` (the filter's spaces) only those show, all of them expanded. `trail` is which ancestors' verticals continue
 * beside this row (they have siblings below), `last` whether `s` is its parent's last shown child.
 */
function visible(
  data: Spaces,
  expanded: ReadonlySet<string>,
  s: Space,
  keep?: ReadonlySet<string>,
  depth = 0,
  trail: boolean[] = [],
  last = true,
): Shown[] {
  const children = data.childrenOf(s.id).filter((c) => !keep || keep.has(c.id));
  const lines: Line[] = depth ? [...trail.map((on) => (on ? ("pass" as const) : undefined)), last ? "ell" : "tee"] : [];
  const below =
    keep || expanded.has(s.id)
      ? children.flatMap((c, i) =>
          visible(data, expanded, c, keep, depth + 1, depth ? [...trail, !last] : [], i === children.length - 1),
        )
      : [];
  return [{ space: s, depth, hasChildren: children.length > 0, lines }, ...below];
}

/**
 * Folders mode: the whole tree from Home as an outline with connector lines, a caret after the name expanding a space's subspaces in place. A filter
 * narrows it to the spaces it keeps and their ancestors, which show expanded.
 * Up and Down move between rows, Right expands (or goes to the first subspace), Left collapses (or goes to the parent).
 */
export function FolderTree({
  data,
  home,
  open,
  expansion: { expanded, setOpen },
  filter,
  openSpace,
  pin,
  menuFor,
}: {
  data: Spaces;
  home: Space;
  open?: string;
  expansion: Expansion;
  filter: NavFilter;
  openSpace: (s: Space) => void;
  pin?: (s: Space) => void;
  menuFor: SpaceActions["menuFor"];
}) {
  const filtering = isFiltering(filter);
  const keep = filtering ? shownBy(data, filter) : undefined;
  const rows = keep?.size === 0 ? [] : visible(data, expanded, home, keep);
  // An open space inside a collapsed folder isn't revealed; its nearest shown ancestor is selected instead.
  const shownIds = new Set(rows.map((r) => r.space.id));
  const openSpace_ = data.space(open);
  const selected = !openSpace_
    ? undefined
    : shownIds.has(openSpace_.id)
      ? openSpace_.id
      : data.ancestorsOf(openSpace_).findLast((a) => shownIds.has(a.id))?.id;
  const isOpen = (r: Shown) => r.hasChildren && (filtering || expanded.has(r.space.id));

  // A collapsed parent shows that something inside it is working.
  const inside = (r: Shown) => r.hasChildren && !isOpen(r) && childrenWorking(data, r.space);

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
    <div className="ms-nav-list ms-nav-tree" onKeyDown={onKeyDown}>
      {filtering && !rows.length && <EmptyState label="Nothing matches" />}
      {rows.map((r) => (
        <SpaceRow
          key={r.space.id}
          space={r.space}
          depth={r.depth}
          lines={r.lines}
          open={selected}
          openSpace={openSpace}
          pin={pin}
          menuFor={menuFor}
          refresh={filter.activity ? data.refresh : undefined}
          caret={
            r.hasChildren &&
            !filtering && (
              <IconButton
                name={isOpen(r) ? "down" : "right"}
                label={`${isOpen(r) ? "Collapse" : "Expand"} ${r.space.name}${inside(r) ? ". Something inside is working" : ""}`}
                aria-expanded={isOpen(r)}
                className={inside(r) ? "ghost ms-nav-caret ms-inside-working" : "ghost ms-nav-caret"}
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
