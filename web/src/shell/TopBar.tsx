import type { Spaces } from "../spaces/spaces";
import { Count } from "../ui/Count";
import { IconButton } from "../ui/Icon";
import { Dock } from "./Dock";
import type { Dock as DockState } from "./dock";

/** The Admin gear, the sidebar toggle with What's new's count, the search icon while the sidebar is closed, the dock, then New space. */
export function TopBar({
  nav,
  dock,
  spaces,
  onNewSpace,
  admin,
  onAdmin,
}: {
  /** The navigator: whether it's showing, and its toggle. */
  nav: { open: boolean; toggle: () => void; jumpToSearch?: () => void };
  dock: DockState;
  spaces: Spaces;
  onNewSpace: () => void;
  /** Whether Admin is showing; the gear opens and closes it. */
  admin: boolean;
  onAdmin: () => void;
}) {
  const waiting = spaces.whatsNew.length;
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
        label={waiting ? `Toggle spaces sidebar (${waiting} in What's new)` : "Toggle spaces sidebar"}
        className="ghost ms-nav-toggle"
        aria-pressed={nav.open}
        onClick={nav.toggle}
      >
        {waiting > 0 && <Count n={waiting} />}
      </IconButton>
      {/* Only while the navigator is closed: open, its own search field is there. */}
      {!nav.open && nav.jumpToSearch && (
        <IconButton name="search" label="Search spaces" className="ghost ms-nav-search" onClick={nav.jumpToSearch} />
      )}
      <Dock dock={dock} spaces={spaces} />
      <IconButton name="plus" label="New space" className="ghost" onClick={onNewSpace} />
    </header>
  );
}
