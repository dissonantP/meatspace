import type { SpaceColor } from "@meatspace/shared";
import {
  type CSSProperties,
  type DragEvent,
  type DragEventHandler,
  type MouseEvent,
  type ReactNode,
  useRef,
} from "react";
import { Menu, type MenuItem, openMenuAt } from "./Menu";
import { spaceColorStyle } from "./SpaceColorField";
import { type TouchDrag, useTouchDrag } from "./touchDrag";
import "./row.css";

export type RowProps = {
  /** The leading `--row-h` slots, before the text: icons, state dots, a chevron button. */
  icons?: ReactNode;
  /** The text, truncated with an ellipsis. */
  children: ReactNode;
  /** The text's tooltip, for when `children` isn't a plain string (which is its own tooltip). */
  title?: string;
  /** Makes the row a button that opens something; it covers the whole row apart from its controls. */
  onOpen?: () => void;
  /** For a row that opens something under it: whether it is open. */
  expanded?: boolean;
  /** The row's ⋯ menu, after any other actions. */
  menu?: MenuItem[];
  /** Heads the ⋯ menu, e.g. with a name the row may cut short. */
  menuHeading?: string;
  /** Trailing actions or status marks, right after the text. */
  actions?: ReactNode;
  /** A strong accent wash, a thick left accent bar and bold text, e.g. the open space. */
  selected?: boolean;
  /** A raised background, e.g. the navigator's root row. */
  raised?: boolean;
  /** Muted text. */
  muted?: boolean;
  /** A space's color, shown as the row's background tint. */
  color?: SpaceColor;
  /** How many levels down a tree it is; each level indents it by `--tree-step`. */
  depth?: number;
  /** Disables opening and the ⋯; controls passed in `icons` and `actions` are the caller's to disable. */
  disabled?: boolean;
  /** Drag and drop: the row's text is the drag handle, the whole row a drop target; `dropping` marks it as where the drag would land. */
  dnd?: {
    onDragStart?: DragEventHandler;
    onDragEnd?: DragEventHandler;
    onDragOver?: DragEventHandler;
    onDragLeave?: DragEventHandler;
    onDrop?: DragEventHandler;
    dropping?: boolean;
    /** A line at its top or bottom, where a dragged row would land between rows. */
    line?: "before" | "after";
    /** This row is the one being dragged. */
    dragging?: boolean;
    /** Identifies the row as a drop target for touch drags. */
    dropId?: string;
    /** Drag by touch: hold the text, then move; the native drag doesn't start from touch. */
    touch?: TouchDrag;
  };
};

/** A long press on touch, or a right click, opens the row's ⋯ menu at the pointer. */
function openMenu(e: MouseEvent<HTMLDivElement>) {
  const more = e.currentTarget.querySelector<HTMLButtonElement>(".ms-row-more");
  if (!more || more.disabled) return;
  e.preventDefault();
  openMenuAt(more, e);
}

/** The row every list in the App is made of: icon slots, then the text, then its actions. */
export function Row({
  icons,
  children,
  title: tooltip,
  onOpen,
  expanded,
  menu,
  menuHeading,
  actions,
  selected,
  raised,
  muted,
  color,
  depth,
  disabled,
  dnd,
}: RowProps) {
  const text = useRef<HTMLButtonElement>(null);
  const touching = useTouchDrag(text, dnd?.touch);
  const title = tooltip ?? (typeof children === "string" ? children : undefined);
  const classes = [
    "ms-row",
    selected && "selected",
    raised && "raised",
    muted && "muted",
    color && "colored",
    disabled && "disabled",
    dnd?.dropping && "dropping",
    dnd?.dragging && "dragging",
  ];
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a shortcut to the ⋯ button, which is the accessible way in
    <div
      className={classes.filter(Boolean).join(" ")}
      style={{
        ...(depth !== undefined && ({ "--depth": depth } as CSSProperties)),
        ...spaceColorStyle(color),
      }}
      onContextMenu={menu ? openMenu : undefined}
      data-drop-id={dnd?.dropId}
      data-line={dnd?.line}
      onDragOver={dnd?.onDragOver}
      onDragLeave={dnd?.onDragLeave}
      onDrop={dnd?.onDrop}
    >
      {icons}
      {onOpen ? (
        <button
          type="button"
          className="ms-row-text ms-row-open"
          title={title}
          disabled={disabled}
          aria-current={selected || undefined}
          aria-expanded={expanded}
          onClick={onOpen}
          ref={text}
          draggable={dnd?.onDragStart ? true : undefined}
          onDragStart={
            dnd?.onDragStart &&
            ((e: DragEvent) => {
              // A finger on it is the touch drag's; the browser's own drag would cancel it.
              if (touching.current) e.preventDefault();
              else dnd.onDragStart?.(e);
            })
          }
          onDragEnd={dnd?.onDragEnd}
        >
          {children}
        </button>
      ) : (
        <span className="ms-row-text" title={title}>
          {children}
        </span>
      )}
      {actions}
      {menu && (
        <Menu label="More" items={menu} heading={menuHeading} className="ghost ms-row-more" disabled={disabled} />
      )}
    </div>
  );
}
