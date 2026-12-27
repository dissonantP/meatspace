import { type Pin, pinLabel, samePin, usePins } from "../shell/pins";
import { tabInfo } from "../space/tabs";
import type { Space, Spaces } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { Glyph, IconButton } from "../ui/Icon";
import { EmptyState } from "../ui/StatePatterns";
import { SpaceRow } from "./SpaceRow";

/** Pinned mode: the pins as rows in their order, each naming its tab; a tap opens the space on it, the x unpins. */
export function PinnedList({
  data,
  open,
  openSpace,
  menuFor,
}: {
  data: Spaces;
  /** The space and tab showing. */
  open?: Pin;
  openSpace: (s: Space, tab: string) => void;
  menuFor: SpaceActions["menuFor"];
}) {
  const pins = usePins();
  const pinned = pins.shown(data);
  return (
    <div className="ms-nav-list ms-nav-pins">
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
                {label}
                {/* Two pinned spaces with one name: the parent tells them apart. */}
                {full !== space.name && ` · ${full.slice(0, -space.name.length - " / ".length)}`}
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
    </div>
  );
}
