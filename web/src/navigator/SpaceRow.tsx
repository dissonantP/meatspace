import type { ReactNode } from "react";
import { OfflineMark } from "../spaces/HostOffline";
import type { Space } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { NeedsYouMark } from "../ui/NeedsYouMark";
import { Row, type RowProps } from "../ui/Row";
import { StateIndicator } from "../ui/State";

/** A space's row in the navigator's tree modes: a chevron slot, its state dot, its name, its offline mark and ⋯. */
export function SpaceRow({
  space: s,
  open,
  openSpace,
  menuFor,
  chevron,
  trailing,
  depth,
  raised,
}: {
  space: Space;
  /** The open space's id, whose row is selected. */
  open?: string;
  openSpace: (s: Space) => void;
  menuFor: SpaceActions["menuFor"];
  /** The first icon slot's button; empty without one. */
  chevron?: ReactNode;
  /** Extra controls after the offline mark. */
  trailing?: ReactNode;
} & Pick<RowProps, "depth" | "raised">) {
  return (
    <Row
      depth={depth}
      raised={raised}
      selected={s.id === open}
      color={s.color}
      onOpen={() => openSpace(s)}
      actions={
        <>
          <OfflineMark host={s.offlineHost} />
          {trailing}
        </>
      }
      menu={menuFor(s)}
      icons={
        <>
          {chevron || <span className="ms-icon" />}
          <span className="ms-icon">
            <StateIndicator state={s.state} dot />
          </span>
          {s.needsYou && <NeedsYouMark />}
        </>
      }
    >
      {s.name}
    </Row>
  );
}
