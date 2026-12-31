import { HOME_SPACE_ID } from "@meatspace/shared";
import { type DragEvent, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { errorText } from "../api";
import type { NotMoved } from "../linked/LinkedList";
import { matches } from "../shortcuts/shortcuts";
import { OfflineMark } from "../spaces/HostOffline";
import { machineOf } from "../spaces/machine";
import { moveSpace, type Space, type Spaces } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { IconButton } from "../ui/Icon";
import { EmptyState, ErrorState } from "../ui/StatePatterns";
import { treeKey } from "../ui/tree";
import type { Expansion } from "./expansion";
import { isFiltering, type NavFilter, shownBy } from "./filter";
import { MachineHeader, PartMark } from "./MachineHeader";
import { closedKey, machinesOf, sameMachine } from "./machines";
import { edgeAt, placeBeside, stepped } from "./reorder";
import { type Line, SpaceRow } from "./SpaceRow";
import { useDragScroll } from "./useDragScroll";

/** The drag data type of a space row dragged to move it. */
const ROW_DRAG = "application/x-meatspace-row";
/** How long a drag hovers over a collapsed space before it expands. */
const EXPAND_AFTER_MS = 600;
/** What a drop target that isn't a space is known by. */
const MACHINE_DROP = "machine:";
export const LINKED_DROP = "linked:";
export const NOT_YET = "Moving a space onto or out of a linked Meatspace can't be done yet";

const isWorking = (s: Space) => s.state === "working" || s.state === "restarting";

/** A space's subspaces on its own machine: the ones under it in the tree. */
const under = (data: Spaces, s: Space) => data.childrenOf(s.id).filter((c) => sameMachine(c, s));

/** Whether any space under `s`, at any depth, is working or restarting. */
function childrenWorking(data: Spaces, s: Space): boolean {
  return under(data, s).some((c) => isWorking(c) || childrenWorking(data, c));
}

/** A row of a tree, of this Meatspace's spaces or of a linked one's. */
export type Shown<T = Space> = { space: T; depth: number; hasChildren: boolean; lines: Line[] };

/**
 * `s` and what a tree shows under it, in order, each with its depth, whether it has any under it and its connector
 * lines. `trail` is which ancestors' verticals continue beside this row (they have siblings below), `last` whether `s`
 * is its parent's last shown child.
 */
export function branch<T>(
  childrenOf: (s: T) => T[],
  isOpen: (s: T) => boolean,
  s: T,
  depth = 0,
  trail: boolean[] = [],
  last = true,
): Shown<T>[] {
  const children = childrenOf(s);
  const lines: Line[] = depth ? [...trail.map((on) => (on ? ("pass" as const) : undefined)), last ? "ell" : "tee"] : [];
  const below = isOpen(s)
    ? children.flatMap((c, i) =>
        branch(childrenOf, isOpen, c, depth + 1, depth ? [...trail, !last] : [], i === children.length - 1),
      )
    : [];
  return [{ space: s, depth, hasChildren: children.length > 0, lines }, ...below];
}

/**
 * Each machine with the rows of its part: all of it that's expanded, or with a filter on, what the filter keeps, all of
 * it expanded. A machine with nothing to show is left out.
 */
function machineRows(data: Spaces, expanded: ReadonlySet<string>, filter: NavFilter) {
  const keep = isFiltering(filter) ? shownBy(data, filter) : undefined;
  const kept = (s: Space) => !keep || keep.has(s.id);
  return machinesOf(data).flatMap((machine) => {
    const rows = machine.roots.filter(kept).flatMap((root) =>
      branch(
        (s) => under(data, s).filter(kept),
        (s) => !!keep || expanded.has(s.id),
        root,
      ),
    );
    return rows.length ? [{ ...machine, rows }] : [];
  });
}

/**
 * The tree's rows of spaces in the order they show. `headed`: the parts have headers, and one that's closed shows none.
 */
export function treeRows(data: Spaces, expanded: ReadonlySet<string>, filter: NavFilter, headed: boolean): Shown[] {
  const machines = machineRows(data, expanded, filter);
  const hasHeaders = headed || machinesOf(data).length > 1;
  return machines.flatMap((m) => (hasHeaders && expanded.has(closedKey(m.host)) ? [] : m.rows));
}

/**
 * Folders mode: the whole tree as an outline with connector lines, a caret after the name expanding a space's subspaces
 * in place. With spaces on several machines, or linked Meatspaces (`linked`), it has a part for each, under a header
 * that closes it. Dragging a space onto another machine's part asks to move it there. A filter narrows it to the spaces
 * it keeps and their ancestors, which show expanded.
 * Up and Down move between rows, Right expands (or goes to the first subspace), Left collapses (or goes to the parent).
 */
export function FolderTree({
  data,
  open,
  expansion: { expanded, setOpen },
  filter,
  openSpace,
  menuFor,
  onMachine,
  linked,
}: {
  data: Spaces;
  open?: string;
  expansion: Expansion;
  filter: NavFilter;
  openSpace: (s: Space) => void;
  menuFor: SpaceActions["menuFor"];
  /** Asks to move a space to another machine. */
  onMachine: SpaceActions["moveToMachine"];
  /** The linked Meatspaces' parts, which follow this one's. */
  linked?: (notMoved: NotMoved) => ReactNode;
}) {
  const [dragged, setDragged] = useState<Space>();
  const [over, setOver] = useState<string>();
  // Where the drag would land between rows, when that's where it points.
  const [gap, setGap] = useState<ReturnType<typeof placeBeside>>();
  const list = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const hover = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  // The spaces the current drag's hovering expanded.
  const hoverOpened = useRef(new Set<string>());
  const [byTouch, setByTouch] = useState(false);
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

  // Onto another machine it's a move there. On its own, the move dialog's rules: not into itself, its subspaces or its
  // current parent.
  const canDrop = (to: Space) =>
    !!dragged &&
    (!sameMachine(dragged, to) ||
      (to.id !== dragged.id && to.id !== dragged.parent && !data.ancestorsOf(to).some((a) => a.id === dragged.id)));
  // Its own machine's name takes it to the root there.
  // A finger can't take it to the root there: reaching for the list's edge to scroll would do it unasked.
  const canDropOnMachine = (host: string) =>
    !!dragged && (machineOf(dragged) !== host || (!byTouch && !!dragged.parent));
  const endDrag = () => {
    scrollFor(undefined);
    setByTouch(false);
    clearHover();
    hoverOpened.current.clear();
    setDragged(undefined);
    setOver(undefined);
    setGap(undefined);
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
  const move = (moving: Space, parent: string | null, index?: number) =>
    moveSpace(moving.id, parent, index)
      .then(() => data.refresh())
      .catch((err) => setError(errorText(err)));
  const dropOnMachine = (moving: Space, host: string) => {
    endDrag();
    if (machineOf(moving) === host) void move(moving, null);
    else onMachine(moving, host);
  };
  const dropOn = (moving: Space, to: Space) => {
    if (!sameMachine(moving, to)) return dropOnMachine(moving, machineOf(to));
    // A destination that was closed before the drag stays closed: one the hover expanded, or one with no subspaces
    // yet, which may still be remembered as expanded from when it had some.
    // Home starts open, so it isn't closed for having been empty.
    const empty = to.id !== HOME_SPACE_ID && !under(data, to).length;
    if (hoverOpened.current.has(to.id) || empty) setOpen(to.id, false);
    endDrag();
    void move(moving, to.id);
  };
  // Where a drag at height `y` over the row of `id` lands between rows, if it points at a gap it can go in.
  const gapAt = (moving: Space, id: string | undefined, y: number) => {
    const r = rows.find((x) => x.space.id === id);
    const row = r && list.current?.querySelector(`[data-drop-id="${id}"]`);
    const edge = row && edgeAt(row.getBoundingClientRect(), y);
    if (!r || !edge) return;
    const first = isOpen(r) ? rows[rows.indexOf(r) + 1]?.space : undefined;
    const to = placeBeside(data, moving, r.space, edge, first);
    // A finger doesn't take a space to the root, by a gap either.
    return byTouch && moving.parent && to && to.parent === null ? null : to;
  };
  const hoverGap = (to: ReturnType<typeof placeBeside>) => {
    clearHover();
    setOver(undefined);
    setGap(to ?? undefined);
  };
  const dropInGap = (moving: Space, to: NonNullable<ReturnType<typeof placeBeside>>) => {
    endDrag();
    void move(moving, to.parent, to.index);
  };
  // What a finger dragging `s` points at.
  const fingerOver = (s: Space, id: string | undefined, y: number) => {
    const r = rows.find((x) => x.space.id === id);
    if (over && over !== id) leave(over);
    const to = gapAt(s, id, y);
    if (to !== undefined) return hoverGap(to);
    setGap(undefined);
    if (id?.startsWith(MACHINE_DROP) && canDropOnMachine(id.slice(MACHINE_DROP.length))) setOver(id);
    if (r && !sameMachine(s, r.space)) setOver(`${MACHINE_DROP}${machineOf(r.space)}`);
    else if (r && canDrop(r.space)) hoverOver(r.space, r.hasChildren, isOpen(r));
  };
  const scrollFor = useDragScroll(list, (id, { y }) => dragged && fingerOver(dragged, id, y));
  const dndFor = (s: Space, hasChildren: boolean, opened: boolean) => ({
    dropId: s.id,
    dragging: dragged?.id === s.id,
    // Touch: the same rules, with the drop target found under the finger.
    touch:
      s.id !== HOME_SPACE_ID
        ? {
            onPick: () => {
              setError(undefined);
              setByTouch(true);
              setDragged(s);
            },
            onOver: (id: string | undefined, at: { x: number; y: number }) => {
              scrollFor(at);
              fingerOver(s, id, at.y);
            },
            onDrop: (id: string | undefined, { y }: { y: number }) => {
              const beside = gapAt(s, id, y);
              if (beside === null) return endDrag();
              if (beside) return dropInGap(s, beside);
              const to = data.space(id);
              const host = id?.startsWith(MACHINE_DROP) ? id.slice(MACHINE_DROP.length) : undefined;
              if (to && canDrop(to)) dropOn(s, to);
              else if (host !== undefined && canDropOnMachine(host)) dropOnMachine(s, host);
              else if (id?.startsWith(LINKED_DROP)) notYet();
              else endDrag();
            },
            onCancel: endDrag,
          }
        : undefined,
    // Home can't move.
    onDragStart:
      s.id !== HOME_SPACE_ID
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
      const to = dragged && gapAt(dragged, s.id, e.clientY);
      // A gap that takes nothing: no drop, and no nesting in the row either.
      if (to === null) return hoverGap(to);
      if (!to) setGap(undefined);
      if (!to && !canDrop(s)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (to) return hoverGap(to);
      // Onto another machine it's the machine it goes to, not under the space: its header says so.
      if (dragged && !sameMachine(dragged, s)) setOver(`${MACHINE_DROP}${machineOf(s)}`);
      else hoverOver(s, hasChildren, opened);
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      leave(s.id);
      setGap(undefined);
    },
    onDrop: (e: DragEvent) => {
      const to = dragged && gapAt(dragged, s.id, e.clientY);
      if (to === null) return;
      if (dragged && to) {
        e.preventDefault();
        return dropInGap(dragged, to);
      }
      if (!dragged || !canDrop(s)) return;
      e.preventDefault();
      dropOn(dragged, s);
    },
    dropping: over === s.id && canDrop(s) && !!dragged && sameMachine(dragged, s),
    line: gap?.beside.id === s.id ? gap.edge : undefined,
  });

  const headerDnd = (host: string) => ({
    dropId: `${MACHINE_DROP}${host}`,
    onDragOver: (e: DragEvent) => {
      if (!canDropOnMachine(host)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setGap(undefined);
      setOver(`${MACHINE_DROP}${host}`);
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      leave(`${MACHINE_DROP}${host}`);
    },
    onDrop: (e: DragEvent) => {
      if (!dragged || !canDropOnMachine(host)) return;
      e.preventDefault();
      dropOnMachine(dragged, host);
    },
    dropping: over === `${MACHINE_DROP}${host}`,
  });

  // A drag onto or out of a linked Meatspace ends there, saying so.
  const notYet = () => {
    endDrag();
    setError(NOT_YET);
  };
  const notMoved: NotMoved = (id) => ({
    dropId: id,
    // Its spaces can be picked up (not its header), only to be told.
    ...(id.includes("~") && {
      onDragStart: (e: DragEvent) => {
        e.dataTransfer.setData(ROW_DRAG, id);
        setError(undefined);
      },
      onDragEnd: notYet,
      touch: { onPick: () => setError(undefined), onOver: () => {}, onDrop: notYet, onCancel: endDrag },
    }),
    onDragOver: (e: DragEvent) => {
      if (!dragged) return;
      e.preventDefault();
      setOver(id);
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      leave(id);
    },
    onDrop: (e: DragEvent) => {
      if (!dragged) return;
      e.preventDefault();
      notYet();
    },
    dropping: over === id && !!dragged,
  });

  const filtering = isFiltering(filter);
  const headed = !!linked || machinesOf(data).length > 1;
  const machines = machineRows(data, expanded, filter);
  const rows = treeRows(data, expanded, filter, headed);
  // With no machine names to drop on, a drag shows a row that takes the space to the root.
  const rootHost = !headed && !byTouch && dragged?.parent ? machineOf(dragged) : undefined;
  const rootDrop = rootHost === undefined ? undefined : headerDnd(rootHost);
  // An open space inside a collapsed folder isn't revealed; its nearest shown ancestor is selected instead.
  const shownIds = new Set(rows.map((r) => r.space.id));
  const openSpace_ = data.space(open);
  const selected = !openSpace_
    ? undefined
    : shownIds.has(openSpace_.id)
      ? openSpace_.id
      : data.ancestorsOf(openSpace_).findLast((a) => shownIds.has(a.id) && sameMachine(a, openSpace_))?.id;
  const isOpen = (r: Shown) => r.hasChildren && (filtering || expanded.has(r.space.id));

  // A collapsed parent shows that something inside it is working.
  const inside = (r: Shown) => r.hasChildren && !isOpen(r) && childrenWorking(data, r.space);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>(".ms-row-open")];
    const at = buttons.indexOf(e.target as HTMLElement);
    if (at < 0) return;
    const id = (e.target as Element).closest("[data-drop-id]")?.getAttribute("data-drop-id");
    const r = rows.find((x) => x.space.id === id);
    const step = matches(e.nativeEvent, "spaceUp") ? -1 : matches(e.nativeEvent, "spaceDown") ? 1 : 0;
    if (r && step) {
      e.preventDefault();
      const to = stepped(data, r.space, step, (id) => shownIds.has(id));
      if (to) void move(r.space, to.parent, to.index);
      return;
    }
    // A machine's header and a linked space's row open and close by their own caret.
    if (!r && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      const closed = e.key === "ArrowRight";
      const caret = (e.target as Element)
        .closest(".ms-row")
        ?.querySelector<HTMLButtonElement>(`button[aria-expanded="${!closed}"]:not(.ms-row-open, .ms-row-more)`);
      if (!caret) return;
      e.preventDefault();
      caret.click();
      return;
    }
    // Right on a closed space expands it, Left on an open one collapses it.
    if (r && treeKey(e, r.hasChildren ? isOpen(r) : undefined, (to) => setOpen(r.space.id, to))) return;
    const parent = r && buttons.findIndex((b) => b.closest(`[data-drop-id="${r.space.parent}"]`));
    const to = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: buttons.length - 1,
      ArrowRight: r?.hasChildren ? at + 1 : at,
      ArrowLeft: parent ?? at,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    buttons[to]?.focus();
  };

  const row = (r: Shown) => (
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
      machineNamed={headed}
      marksPin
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
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys move focus between the rows' own buttons.
    <div className="ms-nav-list ms-nav-tree" onKeyDown={onKeyDown} ref={list}>
      {error && (
        // In view wherever in the list the drag ended.
        <div className="ms-nav-error">
          <ErrorState message={error} onDismiss={() => setError(undefined)} />
        </div>
      )}
      {filtering && !machines.length && (
        // The linked parts below aren't filtered, so it says whose don't.
        <EmptyState label={linked ? "None of this Meatspace's spaces match" : "Nothing matches"} />
      )}
      {machines.map((machine) => {
        if (!headed) return machine.rows.map(row);
        const closed = expanded.has(closedKey(machine.host));
        const away = machine.spaces.find((s) => s.offlineHost || s.asleepHost);
        return (
          <section key={machine.host} aria-label={`Spaces on ${machine.host}`}>
            <MachineHeader
              name={machine.host}
              open={!closed}
              onToggle={() => setOpen(closedKey(machine.host), !closed)}
              dnd={headerDnd(machine.host)}
              actions={
                <>
                  {closed && <PartMark spaces={machine.spaces} />}
                  <OfflineMark host={away?.offlineHost} asleep={away?.asleepHost} />
                </>
              }
            />
            {!closed && machine.rows.map(row)}
          </section>
        );
      })}
      {linked?.(notMoved)}
      {rootDrop && (
        // A drag's target only; the keys and Move to… do the same.
        // biome-ignore lint/a11y/noStaticElementInteractions: see above
        <div
          className="ms-nav-root-drop"
          data-drop-id={rootDrop.dropId}
          data-dropping={rootDrop.dropping || undefined}
          onDragOver={rootDrop.onDragOver}
          onDragLeave={rootDrop.onDragLeave}
          onDrop={rootDrop.onDrop}
        >
          The root of {rootHost}
        </div>
      )}
    </div>
  );
}
