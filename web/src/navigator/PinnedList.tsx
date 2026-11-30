import type { Dock } from "../shell/dock";
import type { Space, Spaces } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { IconButton } from "../ui/Icon";
import { EmptyState } from "../ui/StatePatterns";
import { SpaceRow } from "./SpaceRow";

/** Pinned mode: the dock's spaces as rows in dock order; a tap opens one, the x button unpins it. */
export function PinnedList({
  data,
  dock,
  open,
  openSpace,
  menuFor,
}: {
  data: Spaces;
  dock: Pick<Dock, "ids" | "close">;
  open?: string;
  openSpace: (s: Space) => void;
  menuFor: SpaceActions["menuFor"];
}) {
  const pinned = dock.ids.flatMap((id) => data.space(id) ?? []);
  return (
    <div className="ms-nav-list">
      {!pinned.length && <EmptyState label="Nothing pinned" />}
      {pinned.map((s) => (
        <SpaceRow
          key={s.id}
          space={s}
          open={open}
          openSpace={openSpace}
          menuFor={menuFor}
          trailing={
            <IconButton name="x" label={`Unpin ${s.name}`} className="ghost" onClick={() => dock.close(s.id)} />
          }
        />
      ))}
    </div>
  );
}
