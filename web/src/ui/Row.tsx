import type { SpaceColor } from "@meatspace/shared";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { Menu, type MenuItem, openMenuAt } from "./Menu";
import { spaceColorStyle } from "./SpaceColorField";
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
  /** A double click on the row, e.g. pinning what a single click only previews. */
  onDoubleOpen?: () => void;
  /** For a row that opens something under it: whether it is open. */
  expanded?: boolean;
  /** The row's ⋯ menu, after any other actions. */
  menu?: MenuItem[];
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
  onDoubleOpen,
  expanded,
  menu,
  actions,
  selected,
  raised,
  muted,
  color,
  depth,
  disabled,
}: RowProps) {
  const title = tooltip ?? (typeof children === "string" ? children : undefined);
  const classes = [
    "ms-row",
    selected && "selected",
    raised && "raised",
    muted && "muted",
    color && "colored",
    disabled && "disabled",
  ];
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a shortcut to the ⋯ button, which is the accessible way in
    <div
      className={classes.filter(Boolean).join(" ")}
      style={{ ...(depth !== undefined && ({ "--depth": depth } as CSSProperties)), ...spaceColorStyle(color) }}
      onContextMenu={menu ? openMenu : undefined}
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
          onDoubleClick={onDoubleOpen}
        >
          {children}
        </button>
      ) : (
        <span className="ms-row-text" title={title}>
          {children}
        </span>
      )}
      {actions}
      {menu && <Menu label="More" items={menu} className="ghost ms-row-more" disabled={disabled} />}
    </div>
  );
}
