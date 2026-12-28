import { keyLabel } from "../shortcuts/keys";
import { keysFor } from "../shortcuts/shortcuts";
import { useChangedShortcuts } from "../shortcuts/store";
import type { Spaces } from "../spaces/spaces";
import { Count } from "../ui/Count";
import { IconButton } from "../ui/Icon";
import { PinRow } from "./PinRow";
import { type Pin, type ShownPin, usePins } from "./pins";

/** The Admin gear, the sidebar toggle with What's new's count, the tracker, the search icon while the sidebar is closed, the pins, then New space. */
export function TopBar({
  nav,
  spaces,
  onNewSpace,
  admin,
  onAdmin,
  tracker,
  onTracker,
  openPin,
  onOpenPin,
  review,
}: {
  /** The navigator: whether it's showing, and its toggle. */
  nav: { open: boolean; toggle: () => void; jumpToSearch?: () => void };
  spaces: Spaces;
  onNewSpace: () => void;
  /** Whether Admin is showing; the gear opens and closes it. */
  admin: boolean;
  onAdmin: () => void;
  /** Whether the tracker is showing. */
  tracker: boolean;
  onTracker: () => void;
  /** The space and tab showing. */
  openPin?: Pin;
  onOpenPin: (pinned: ShownPin) => void;
  /** How many shared items wait for the user's review, and the way to it. */
  review: { waiting: number; open: () => void };
}) {
  const waiting = spaces.whatsNew.length;
  const [sidebarKeys] = keysFor("toggleSidebar", useChangedShortcuts());
  const pinned = usePins().shown(spaces);
  const pins = pinned.length > 0 && <PinRow pinned={pinned} spaces={spaces} open={openPin} onOpen={onOpenPin} />;
  return (
    <header className="ms-topbar">
      <IconButton
        name="settings"
        label="Admin"
        className="ghost ms-admin-toggle"
        aria-pressed={admin}
        onClick={onAdmin}
      />
      <IconButton
        name="spaces"
        label={`Toggle spaces sidebar${sidebarKeys ? ` (${keyLabel(sidebarKeys)})` : ""}${waiting ? ` (${waiting} in What's new)` : ""}`}
        className="ghost ms-nav-toggle"
        aria-pressed={nav.open}
        onClick={nav.toggle}
      >
        {waiting > 0 && <Count n={waiting} />}
      </IconButton>
      <IconButton
        name="board"
        label="Tracker"
        className="ghost ms-nav-tracker"
        aria-current={tracker ? "page" : undefined}
        onClick={onTracker}
      />
      {/* Only while the navigator is closed: open, its own search field is there. */}
      {!nav.open && nav.jumpToSearch && (
        <IconButton name="search" label="Search spaces" className="ghost ms-nav-search" onClick={nav.jumpToSearch} />
      )}
      {pins}
      <IconButton name="plus" label="New space" className="ghost" onClick={onNewSpace} />
      {review.waiting > 0 && (
        <IconButton
          name="shield"
          label={`Review ${review.waiting} shared ${review.waiting === 1 ? "change" : "changes"}`}
          className="ghost ms-review-toggle"
          onClick={review.open}
        >
          <Count n={review.waiting} />
        </IconButton>
      )}
    </header>
  );
}
