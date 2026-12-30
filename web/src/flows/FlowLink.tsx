import type { ReactNode } from "react";
import { Link } from "../Link";
import { isPlainClick } from "../route";

/**
 * A link to a workflow's editor: in the space's Workflows tab, or in Admin with no `spaceId`. A plain click
 * calls `onOpen`, which may open it where an address can't say (the side pane); it stays out of what's around it.
 */
export function FlowLink({
  id,
  spaceId,
  onOpen,
  label,
  children,
}: {
  id: string;
  spaceId?: string | undefined;
  onOpen: (id: string) => void;
  label?: string | undefined;
  children: ReactNode;
}) {
  return (
    <Link
      to={
        spaceId
          ? { view: "space", space: spaceId, tab: "tasks", workflow: id }
          : { view: "admin", section: "workflows", item: id }
      }
      keepNav
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        if (!isPlainClick(e)) return;
        e.preventDefault();
        onOpen(id);
      }}
    >
      {children}
    </Link>
  );
}
