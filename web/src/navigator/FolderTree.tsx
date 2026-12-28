import { type DragEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { errorText } from "../api";
import { moveSpace, type Space, type Spaces } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { IconButton } from "../ui/Icon";
import { EmptyState, ErrorState } from "../ui/StatePatterns";
import type { Expansion } from "./expansion";
import { isFiltering, type NavFilter, shownBy } from "./filter";
import { type Line, SpaceRow } from "./SpaceRow";

/** The drag data type of a space row dragged to move it. */
const ROW_DRAG = "application/x-meatspace-row";
/** How long a drag hovers over a collapsed space before it expands. */
const EXPAND_AFTER_MS = 600;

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

/** The tree's rows from Home: all of it that's expanded, or with a filter on, what the filter keeps. */
export function treeRows(data: Spaces, home: Space, expanded: ReadonlySet<string>, filter: NavFilter): Shown[] {
  const keep = isFiltering(filter) ? shownBy(data, filter) : undefined;
  return keep?.size === 0 ? [] : visible(data, expanded, home, keep);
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
  menuFor,
}: {
  data: Spaces;
  home: Space;
  open?: string;
  expansion: Expansion;
  filter: NavFilter;
  openSpace: (s: Space) => void;
  menuFor: SpaceActions["menuFor"];
}) {
  const [dragged, setDragged] = useState<Space>();
  const [over, setOver] = useState<string>();
  const [error, setError] = useState<string>();
  const hover = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  // The spaces the current drag's hovering expanded.
  const hoverOpened = useRef(new Set<string>());
  const clearHover = () => {
    if (hover.current) clearTimeout(hover.current.timer);
    hover.current = undefined;
  };
  useEffect(
    () => () => {
      if (hover.current) clearTimeout(hover.current.timer);
    },
    [],
  );

  // The move dialog's rules: not into itself, its subspaces or its current parent.
  const canDrop = (to: Space) =>
    !!dragged &&
    to.id !== dragged.id &&
    to.id !== dragged.parent &&
    !data.ancestorsOf(to).some((a) => a.id === dragged.id);
  const endDrag = () => {
    clearHover();
    hoverOpened.current.clear();
    setDragged(undefined);
    setOver(undefined);
  };
  // Hovering a drop target: outlines it, and expands a collapsed one after a moment.
  const hoverOver = (s: Space, hasChildren: boolean, opened: boolean) => {
    setOver(s.id);
    if (hasChildren && !opened && hover.current?.id !== s.id) {
      clearHover();
      const expand = () => {
        hoverOpened.current.add(s.id);
        setOpen(s.id, true);
      };
      hover.current = { id: s.id, timer: setTimeout(expand, EXPAND_AFTER_MS) };
    }
  };
  const leave = (id: string) => {
    setOver((o) => (o === id ? undefined : o));
    if (hover.current?.id === id) clearHover();
  };
  const dropOn = (moving: Space, to: Space) => {
    // A destination that was closed before the drag stays closed: one the hover expanded, or one with no subspaces
    // yet, which may still be remembered as expanded from when it had some.
    if (hoverOpened.current.has(to.id) || !data.childrenOf(to.id).length) setOpen(to.id, false);
    endDrag();
    moveSpace(moving.id, to.id)
      .then(() => data.refresh())
      .catch((err) => setError(errorText(err)));
  };
  const dndFor = (s: Space, hasChildren: boolean, opened: boolean) => ({
    dropId: s.id,
    dragging: dragged?.id === s.id,
    // Touch: the same rules, with the drop target found under the finger.
    touch: s.parent
      ? {
          onPick: () => {
            setError(undefined);
            setDragged(s);
          },
          onOver: (id: string | undefined) => {
            const r = rows.find((x) => x.space.id === id);
            if (over && over !== id) leave(over);
            if (r && canDrop(r.space)) hoverOver(r.space, r.hasChildren, isOpen(r));
          },
          onDrop: (id: string | undefined) => {
            const to = data.space(id);
            if (to && canDrop(to)) dropOn(s, to);
            else endDrag();
          },
          onCancel: endDrag,
        }
      : undefined,
    // Home is the root; it can't move.
    onDragStart: s.parent
      ? (e: DragEvent) => {
          e.dataTransfer.setData(ROW_DRAG, s.id);
          e.dataTransfer.effectAllowed = "move";
          setError(undefined);
          // Re-rendering inside dragstart makes Chrome/Edge on Windows cancel the drag (task 362), so set state after it began.
          setTimeout(() => setDragged(s));
        }
      : undefined,
    onDragEnd: endDrag,
    onDragOver: (e: DragEvent) => {
      if (!canDrop(s)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      hoverOver(s, hasChildren, opened);
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      leave(s.id);
    },
    onDrop: (e: DragEvent) => {
      if (!dragged || !canDrop(s)) return;
      e.preventDefault();
      dropOn(dragged, s);
    },
    dropping: over === s.id && canDrop(s),
  });

  const filtering = isFiltering(filter);
  const rows = treeRows(data, home, expanded, filter);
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
      {error && <ErrorState message={error} />}
      {filtering && !rows.length && <EmptyState label="Nothing matches" />}
      {rows.map((r) => (
        <SpaceRow
          key={r.space.id}
          space={r.space}
          depth={r.depth}
          lines={r.lines}
          open={selected}
          openSpace={openSpace}
          menuFor={menuFor}
          dnd={dndFor(r.space, r.hasChildren, isOpen(r))}
          refresh={filter.activity ? data.refresh : undefined}
          afterName={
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
