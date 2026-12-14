import { type MouseEvent, useEffect, useRef } from "react";
import { OfflineMark } from "../spaces/HostOffline";
import type { Spaces } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { Menu, openMenuAt } from "../ui/Menu";
import { spaceColorStyle } from "../ui/SpaceColorField";
import { StateIndicator } from "../ui/State";
import { wheelSideways } from "../ui/sideways";
import type { Dock as DockState } from "./dock";
import { DOCK_DRAG } from "./dockDrag";

/** A right click, or a long press on touch, opens the tab's menu through its hidden button. */
function openMenu(e: MouseEvent<HTMLDivElement>) {
  e.preventDefault();
  const more = e.currentTarget.querySelector<HTMLButtonElement>(".ms-dock-more");
  if (more) openMenuAt(more, e);
}

/** The bar of open spaces: each with its state and name; a click switches to it, x closes it. The one preview tab (italic) shows the space last opened without pinning; a double click or dragging pins it; a right click or long press offers closing the others. */
export function Dock({ dock, spaces }: { dock: DockState; spaces: Spaces }) {
  // Before the spaces load there's nothing to name them by.
  const shown = dock.tabs.flatMap((id) => spaces.space(id) ?? []);
  const bar = useRef<HTMLElement>(null);
  const loaded = !!spaces.spaces;
  // The open space scrolls into view only when it changes (a phone fits only one or two), never on a re-render while the user pans the bar.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the open space changes.
  useEffect(() => {
    if (loaded)
      bar.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [dock.open, loaded]);
  return (
    <nav className="ms-dock" aria-label="Open spaces" ref={bar} onWheel={wheelSideways}>
      {shown.map((s) => (
        // biome-ignore lint/a11y/noStaticElementInteractions: a shortcut to the tab's menu, which is reachable by keyboard through its button
        <div
          key={s.id}
          className={["ms-dock-item", s.color && "colored", s.id === dock.preview && "preview"]
            .filter(Boolean)
            .join(" ")}
          style={spaceColorStyle(s.color)}
          aria-current={s.id === dock.open ? "page" : undefined}
          onContextMenu={openMenu}
        >
          <button
            type="button"
            className="ms-dock-open"
            title={s.name}
            onClick={() => dock.openSpace(s.id)}
            onDoubleClick={() => dock.pin(s.id)}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(DOCK_DRAG, s.id);
              e.dataTransfer.effectAllowed = "copy";
              // Re-rendering the tab inside dragstart makes Chrome/Edge on Windows cancel the drag, so pin after it began.
              setTimeout(() => dock.pin(s.id));
            }}
          >
            <StateIndicator state={s.state} dot />
            <span className="ms-dock-name">{s.name}</span>
            <OfflineMark host={s.offlineHost} />
          </button>
          <IconButton name="x" label={`Close ${s.name}`} className="ghost" onClick={() => dock.close(s.id)} />
          <Menu
            label={`${s.name} tab`}
            className="ghost ms-dock-more"
            items={[{ label: "Close others", icon: "x", onSelect: () => dock.closeOthers(s.id) }]}
          />
        </div>
      ))}
    </nav>
  );
}
