import type { KeyboardEvent, ReactNode } from "react";
import { type Pin, pinLabel, samePin, usePins } from "../shell/pins";
import { tabInfo } from "../space/tabs";
import type { Space, Spaces } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { Glyph, IconButton } from "../ui/Icon";
import { EmptyState } from "../ui/StatePatterns";
import { SpaceRow } from "./SpaceRow";

/** Up and Down move the focus between the rows, as in the folder tree. */
function moveBetweenRows(e: KeyboardEvent<HTMLDivElement>) {
  const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(".ms-row-open")];
  const at = rows.indexOf(e.target as HTMLElement);
  if (!step || at < 0) return;
  e.preventDefault();
  rows[at + step]?.focus();
}

/** Pinned mode: the pins as rows in their order, each naming its tab; a tap opens the space on it, the x unpins. */
export function PinnedList({
  data,
  open,
  openSpace,
  menuFor,
  children,
}: {
  data: Spaces;
  /** The space and tab showing. */
  open?: Pin;
  openSpace: (s: Space, tab: string) => void;
  menuFor: SpaceActions["menuFor"];
  /** What follows the pins: the linked Meatspaces' parts. */
  children?: ReactNode;
}) {
  const pins = usePins();
  const pinned = pins.shown(data);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys move focus between the rows' own buttons.
    <div className="ms-nav-list ms-nav-pins" onKeyDown={moveBetweenRows}>
      {!pinned.length && <EmptyState label="Nothing pinned" />}
      {pinned.map((shown) => {
        const { pin, space } = shown;
        const { label, icon } = tabInfo(pin.tab);
        const full = pinLabel(shown, pinned, data);
        return (
          <SpaceRow
            key={`${pin.space}/${pin.tab}`}
            space={space}
            open={open && samePin(pin, open) ? pin.space : undefined}
            openSpace={(s) => openSpace(s, pin.tab)}
            menuFor={menuFor}
            afterName={
              <span className="ms-nav-pin-tab">
                <Glyph name={icon} />
                <span className={full === space.name ? undefined : "ms-nav-pin-parent"}>
                  {label}
                  {/* Two pinned spaces with one name: the parent tells them apart. */}
                  {full !== space.name && ` · ${full.slice(0, -space.name.length - " / ".length)}`}
                </span>
              </span>
            }
            trailing={
              <IconButton
                name="x"
                label={`Unpin ${space.name}, ${label}`}
                className="ghost"
                onClick={() => pins.remove(pin)}
              />
            }
          />
        );
      })}
      {/* Drawn as the tree draws them. */}
      <div className="ms-nav-tree">{children}</div>
    </div>
  );
}
