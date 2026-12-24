import type { SpaceTab } from "@meatspace/shared";
import { usePins } from "../shell/pins";
import type { Space } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { tabInfo } from "./tabs";

/** Pins the tab showing to the row at the top, or takes it off: the only way anything gets there. */
export function PinButton({ space, tab }: { space: Space; tab: SpaceTab }) {
  const pins = usePins();
  const pin = { space: space.id, tab };
  const pinned = pins.has(pin);
  // A space without a site has no Site to pin.
  if (tab === "site" && !space.siteFolder) return null;
  return (
    <IconButton
      name="pin"
      label={`${pinned ? "Unpin" : "Pin"} ${tabInfo(tab).label} tab`}
      className="ghost ms-pin-button"
      aria-pressed={pinned}
      onClick={() => (pinned ? pins.remove(pin) : pins.add(pin))}
    />
  );
}
