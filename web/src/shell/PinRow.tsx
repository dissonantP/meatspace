import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { keysFor, matches } from "../shortcuts/shortcuts";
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
import { isPinDrag, PIN_DRAG } from "./pinDrag";
import { type Pin, pinParent, type ShownPin, samePin, usePins } from "./pins";
import { usePinDrag } from "./usePinDrag";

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

/** The pins' order, changed by dragging or from the keyboard. */
function useReorder(pinned: ShownPin[], bar: RefObject<HTMLElement | null>) {
  const pins = usePins();
  const keys = pinned.map((p) => keyOf(p.pin));
  const move = (key: string, over: string) => {
    const [a, b] = [key, over].map((k) => pinned[keys.indexOf(k)]?.pin);
    if (a && b) pins.move(a, b);
  };
  const dragging = usePinDrag(bar, keys, move);
  /** The pin moved from the keyboard, which keeps the focus its element can lose by moving. */
  const focus = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (focus.current === undefined) return;
    bar.current?.querySelectorAll<HTMLElement>(".ms-pin-open")[focus.current]?.focus();
    focus.current = undefined;
  });
  const onKey = (e: KeyboardEvent, i: number) => {
    const step = matches(e.nativeEvent, "pinLeft") ? -1 : matches(e.nativeEvent, "pinRight") ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    const [key, over] = [keys[i], keys[i + step]];
    if (!key || !over) return;
    focus.current = i + step;
    move(key, over);
  };
  return { dragging, onKey };
}

/**
 * The pinned tabs: a click opens the space on that tab; a right click or long press opens its menu. Dragged along
 * the strip (by touch, held first) they reorder, as their shortcuts do; dragged with a mouse onto the pane beside
 * the chat, its space shows there. Each shows its space's state when it isn't idle.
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
  const { dragging, onKey } = useReorder(pinned, strip.ref);
  const { drag } = dragging;
  return (
    <nav
      className="ms-pins"
      aria-label="Pinned"
      {...strip}
      data-dragging={drag && (drag.touch ? "touch" : "mouse")}
      onDragOver={(e) => {
        if (!isPinDrag(e.dataTransfer.types) || !dragging.over(e.clientX)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }}
      onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node | null) || dragging.leave()}
      onDrop={(e) => {
        if (!isPinDrag(e.dataTransfer.types)) return;
        e.preventDefault();
        dragging.drop(e.clientX);
      }}
    >
      {pinned.map((shown, i) => (
        <PinItem
          key={keyOf(shown.pin)}
          shown={shown}
          parent={pinParent(shown, pinned, spaces)}
          current={!!open && samePin(shown.pin, open)}
          items={[{ label: "Unpin", icon: "x", onSelect: () => pins.remove(shown.pin) }]}
          onOpen={onOpen}
          dragging={dragging}
          lifted={drag?.from === i}
          shift={drag ? dragging.shift(i) : 0}
          onKeyDown={(e) => onKey(e, i)}
        />
      ))}
    </nav>
  );
}

function PinItem({
  shown,
  parent,
  current,
  items,
  onOpen,
  dragging,
  lifted,
  shift,
  onKeyDown,
}: {
  shown: ShownPin;
  /** Shown after the space's own name, and cut before it. */
  parent: string | undefined;
  current: boolean;
  items: MenuItem[];
  onOpen: (pinned: ShownPin) => void;
  dragging: ReturnType<typeof usePinDrag>;
  lifted: boolean;
  shift: number;
  onKeyDown: (e: KeyboardEvent) => void;
}) {
  const { pin, space } = shown;
  const button = useRef<HTMLButtonElement>(null);
  const touching = useTouchDrag(button, {
    onPick: ({ x }) => dragging.pick(keyOf(pin), x, true),
    onOver: (_, { x }) => dragging.over(x),
    onDrop: (_, { x }) => dragging.drop(x),
    onCancel: dragging.end,
  });
  const dragStart = (e: DragEvent) => {
    // A finger on it is the hold's; the browser's own drag would cancel it.
    if (touching.current) return e.preventDefault();
    e.dataTransfer.setData(PIN_DRAG, space.id);
    // Copied into the pane beside the chat, or moved along the strip.
    e.dataTransfer.effectAllowed = "copyMove";
    // The whole pin, whose fill (the open one's) is what keeps its text readable.
    const pinned = e.currentTarget.parentElement as HTMLElement;
    const { left, top } = pinned.getBoundingClientRect();
    e.dataTransfer.setDragImage(pinned, e.clientX - left, e.clientY - top);
    dragging.pick(keyOf(pin), e.clientX, false);
  };
  const { label, icon } = tabInfo(pin.tab);
  // In full in the tooltip and the menu's heading.
  const name = `${parent ? `${parent} / ` : ""}${space.name}, ${label}`;
  const state = space.needsYou ? "needs you" : space.state !== "idle" ? space.state : undefined;
  const offline = space.offlineHost ? `${space.offlineHost} offline` : space.asleepHost && `${space.asleepHost} asleep`;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a shortcut to the pin's menu, which is reachable by keyboard through its button
    <div
      className={["ms-pin", space.color && "colored", lifted && "lifted"].filter(Boolean).join(" ")}
      style={{ ...spaceColorStyle(space.color), transform: shift ? `translateX(${shift}px)` : undefined }}
      aria-current={current ? "page" : undefined}
      onContextMenu={openMenu}
    >
      <button
        ref={button}
        type="button"
        className="ms-pin-open"
        title={name}
        aria-label={[name, state, offline].filter(Boolean).join(", ")}
        aria-keyshortcuts={[...keysFor("pinLeft"), ...keysFor("pinRight")].join(" ")}
        onClick={() => onOpen(shown)}
        onKeyDown={onKeyDown}
        draggable
        onDragStart={dragStart}
        onDragEnd={dragging.end}
      >
        <Glyph name={icon} />
        {space.needsYou ? <NeedsYouMark /> : space.state !== "idle" && <StateIndicator state={space.state} dot />}
        <span className="ms-pin-label">
          <span className="ms-pin-name">{space.name}</span>
          {parent && <span className="ms-pin-parent">· {parent}</span>}
        </span>
        <OfflineMark host={space.offlineHost} asleep={space.asleepHost} />
      </button>
      <Menu label={`${name} pin`} heading={name} className="ghost ms-pin-more" items={items} />
    </div>
  );
}
