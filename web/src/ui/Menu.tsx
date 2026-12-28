import { type KeyboardEvent, type ToggleEvent, useEffect, useId, useRef, useState } from "react";
import { useAnchored } from "./anchor";
import { Glyph, IconButton } from "./Icon";
import type { IconName } from "./icons";
import "./menu.css";

export type MenuItem = {
  label: string;
  /** Its icon; a choice (`checked` set) gets a check mark instead. */
  icon?: IconName;
  /** Runs when picked, given the menu's button, for something that opens beside it. */
  onSelect: (anchor: HTMLElement | null) => void;
  /** Makes it one of a set of choices, picked or not (a radio item). */
  checked?: boolean;
  /** A destructive action, such as Delete, in the danger color. */
  danger?: boolean;
  /** Heads it and the items next to it of the same group, which then head the menu instead of its `label`. */
  group?: string;
  /** The menu stays open when it's picked, for another choice. */
  stays?: boolean;
};

/** The items in runs of the same group. */
function grouped(items: MenuItem[]) {
  const runs: { group?: string; items: MenuItem[] }[] = [];
  for (const item of items) {
    const run = runs.at(-1);
    if (run && run.group === item.group) run.items.push(item);
    else runs.push({ group: item.group, items: [item] });
  }
  return runs;
}

/** Moves focus between a menu's items for the arrow keys, Home and End, wrapping at the ends. */
function moveFocus(e: KeyboardEvent<HTMLElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[role^=menuitem]")];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  items.at(next % items.length)?.focus();
}

/** Focuses a menu's first item or, in a menu of choices, the one picked. */
function focusFirst(menu: HTMLElement | null) {
  const first = (selector: string) => menu?.querySelector<HTMLElement>(selector);
  (first("[aria-checked=true]") ?? first("[role^=menuitem]"))?.focus();
}

/** Opens the menu of `button` at the pointer of the right click or long press `e`, rather than at the button. */
export function openMenuAt(button: HTMLButtonElement, e: { clientX: number; clientY: number }) {
  button.dataset.at = `${e.clientX},${e.clientY}`;
  button.click();
}

/**
 * An icon button that opens a menu of actions: anchored to the button and kept inside the viewport, or a
 * bottom sheet on a phone. It sits in the top layer, so no scrolling parent or sidebar clips it. Opening
 * focuses the first item; the arrow keys move, Enter picks, and Esc, Tab or a click outside close it,
 * giving focus back to the button.
 */
export function Menu({
  label,
  items,
  icon = "more",
  className = "ghost",
  disabled,
  chip,
  compact,
  heading,
}: {
  /** The button's tooltip and the menu's accessible name. */
  label: string;
  items: MenuItem[];
  icon?: IconName;
  className?: string;
  disabled?: boolean;
  /**
   * Shows the button as a small chip with `icon` (muted), this text (e.g. the current choice) and a
   * chevron. Its menu is headed by `label`, which a phone's sheet otherwise wouldn't show.
   */
  chip?: string;
  /** Shows a chip as just its icon, like a plain menu button; the choice is still in its name. */
  compact?: boolean;
  /** Heads the menu, when the button doesn't say what it's for (a chip's is headed by `label`). */
  heading?: string;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useAnchored(open, menu, button);
  // After it's placed, since a hidden item can't take focus.
  useEffect(() => {
    if (open) focusFirst(menu.current);
  }, [open]);

  const pick = (item: MenuItem) => {
    if (!item.stays) menu.current?.hidePopover();
    item.onSelect(button.current);
  };

  return (
    <>
      {chip === undefined || compact ? (
        <IconButton
          ref={button}
          name={icon}
          label={chip === undefined ? label : `${label}: ${chip}`}
          className={className}
          disabled={disabled}
          popoverTarget={id}
          aria-haspopup="menu"
          aria-expanded={open}
        />
      ) : (
        <button
          ref={button}
          type="button"
          className={`ms-chip ${className}`}
          title={label}
          aria-label={`${label}: ${chip}`}
          disabled={disabled}
          popoverTarget={id}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          <Glyph name={icon} />
          <span className="ms-chip-text">{chip}</span>
          <Glyph name="down" />
        </button>
      )}
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        className="ms-popover ms-menu"
        onToggle={(e: ToggleEvent<HTMLDivElement>) => {
          // A close and reopen before the close's toggle event fires come as one open-to-open toggle, which doesn't change `open`.
          if (e.oldState === "open" && e.newState === "open") focusFirst(e.currentTarget);
          if (e.newState === "closed") delete button.current?.dataset.at;
          setOpen(e.newState === "open");
        }}
        onKeyDown={(e) => (e.key === "Tab" ? e.currentTarget.hidePopover() : moveFocus(e))}
      >
        {(heading || (chip !== undefined && !items[0]?.group)) && (
          <div className="ms-menu-title">{heading ?? label}</div>
        )}
        {grouped(items).map(({ group, items: run }) => {
          const buttons = run.map((item) => (
            <button
              key={`${item.group}:${item.label}`}
              type="button"
              {...(item.checked === undefined
                ? { role: "menuitem" }
                : { role: "menuitemradio", "aria-checked": item.checked })}
              tabIndex={-1}
              className={item.danger ? "ms-menu-danger" : undefined}
              onClick={() => pick(item)}
              // The pointer moves focus, so the arrow keys go on from the item under it.
              onPointerMove={(e) => e.currentTarget.focus()}
            >
              {item.checked !== undefined ? (
                <span className="ms-menu-check">{item.checked && <Glyph name="check" />}</span>
              ) : (
                item.icon && <Glyph name={item.icon} />
              )}
              {item.label}
            </button>
          ));
          return group === undefined ? (
            buttons
          ) : (
            // biome-ignore lint/a11y/useSemanticElements: a menu's group, not a form's fieldset
            <div key={group} role="group" aria-label={group}>
              <div className="ms-menu-title">{group}</div>
              {buttons}
            </div>
          );
        })}
      </div>
    </>
  );
}
