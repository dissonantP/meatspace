import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { tabInfo } from "../space/tabs";
import { OfflineMark } from "../spaces/HostOffline";
import type { Spaces } from "../spaces/spaces";
import { Glyph } from "../ui/Icon";
import { Menu, type MenuItem, openMenuAt } from "../ui/Menu";
import { NeedsYouMark } from "../ui/NeedsYouMark";
import { spaceColorStyle } from "../ui/SpaceColorField";
import { StateIndicator } from "../ui/State";
import { wheelSideways } from "../ui/sideways";
import { type Hidden, hiddenSides } from "../ui/Tabs";
import { useTouchDrag } from "../ui/touchDrag";
import { PIN_DRAG } from "./pinDrag";
import { type Pin, pinLabel, type ShownPin, samePin, usePins } from "./pins";

const keyOf = (pin: Pin) => `${pin.space}/${pin.tab}`;

/** A right click, or a long press on touch, opens the pin's menu through its hidden button. */
function openMenu(e: MouseEvent<HTMLDivElement>) {
  e.preventDefault();
  const more = e.currentTarget.querySelector<HTMLButtonElement>(".ms-pin-more");
  if (more) openMenuAt(more, e);
}

/**
 * The strip's scrolling: the side with pins out of view fades, and the open pin is brought into view when it or
 * the number of pins changes, never on another re-render while the user pans the strip.
 */
function useStrip(open: string | undefined, count: number) {
  const bar = useRef<HTMLElement>(null);
  const [hidden, setHidden] = useState<Hidden>("none");
  const measure = useCallback(() => {
    if (bar.current) setHidden(hiddenSides(bar.current));
  }, []);
  useEffect(() => {
    if (!bar.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar.current);
    return () => observer.disconnect();
  }, [measure]);
  // Pins coming or going change what's hidden without resizing the strip.
  useEffect(measure);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the open pin or the number of pins changes.
  useEffect(() => {
    bar.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [open, count]);
  return { ref: bar, "data-hidden": hidden, onScroll: measure, onWheel: wheelSideways };
}

/**
 * The pinned tabs: a click opens the space on that tab; a right click or long press unpins it or moves it along;
 * dragged onto the pane beside the chat, its space shows there. Each shows its space's state when it isn't idle.
 */
export function PinRow({
  pinned,
  spaces,
  open,
  onOpen,
}: {
  pinned: ShownPin[];
  spaces: Spaces;
  /** The space and tab showing. */
  open?: Pin;
  onOpen: (pinned: ShownPin) => void;
}) {
  const pins = usePins();
  const strip = useStrip(open && keyOf(open), pinned.length);
  const menuOf = ({ pin }: ShownPin, i: number): MenuItem[] => {
    const move = (label: string, icon: "back" | "forward", other?: ShownPin): MenuItem[] =>
      other ? [{ label, icon, onSelect: () => pins.swap(pin, other.pin) }] : [];
    return [
      ...move("Move left", "back", pinned[i - 1]),
      ...move("Move right", "forward", pinned[i + 1]),
      { label: "Unpin", icon: "x", onSelect: () => pins.remove(pin) },
    ];
  };
  return (
    <nav className="ms-pins" aria-label="Pinned" {...strip}>
      {pinned.map((shown, i) => (
        <PinItem
          key={keyOf(shown.pin)}
          shown={shown}
          shownName={pinLabel(shown, pinned, spaces)}
          current={!!open && samePin(shown.pin, open)}
          items={menuOf(shown, i)}
          onOpen={onOpen}
        />
      ))}
    </nav>
  );
}

/** A hold opens the menu as it does on a sidebar row; a pin isn't reordered by dragging, so the drag does nothing. */
const HOLD_ONLY = { onPick() {}, onOver() {}, onDrop() {}, onCancel() {} };

function PinItem({
  shown,
  shownName,
  current,
  items,
  onOpen,
}: {
  shown: ShownPin;
  shownName: string;
  current: boolean;
  items: MenuItem[];
  onOpen: (pinned: ShownPin) => void;
}) {
  const { pin, space } = shown;
  const button = useRef<HTMLButtonElement>(null);
  const touching = useTouchDrag(button, HOLD_ONLY);
  const { label, icon } = tabInfo(pin.tab);
  const name = `${shownName}, ${label}`;
  const state = space.needsYou ? "needs you" : space.state !== "idle" ? space.state : undefined;
  const offline = space.offlineHost && `${space.offlineHost} offline`;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a shortcut to the pin's menu, which is reachable by keyboard through its button
    <div
      className={space.color ? "ms-pin colored" : "ms-pin"}
      style={spaceColorStyle(space.color)}
      aria-current={current ? "page" : undefined}
      onContextMenu={openMenu}
    >
      <button
        ref={button}
        type="button"
        className="ms-pin-open"
        title={name}
        aria-label={[name, state, offline].filter(Boolean).join(", ")}
        onClick={() => onOpen(shown)}
        draggable
        onDragStart={(e) => {
          // A finger on it is the hold's; the browser's own drag would cancel it.
          if (touching.current) {
            e.preventDefault();
            return;
          }
          e.dataTransfer.setData(PIN_DRAG, space.id);
          e.dataTransfer.effectAllowed = "copy";
        }}
      >
        <Glyph name={icon} />
        {space.needsYou ? <NeedsYouMark /> : space.state !== "idle" && <StateIndicator state={space.state} dot />}
        <span className="ms-pin-name">{shownName}</span>
        <OfflineMark host={space.offlineHost} />
      </button>
      <Menu label={`${name} pin`} heading={name} className="ghost ms-pin-more" items={items} />
    </div>
  );
}
