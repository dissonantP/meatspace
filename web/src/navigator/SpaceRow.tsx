import type { CSSProperties, ReactNode } from "react";
import { OfflineMark } from "../spaces/HostOffline";
import { markSeen, type Space } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { IconButton } from "../ui/Icon";
import { NeedsYouMark } from "../ui/NeedsYouMark";
import { Row, type RowProps } from "../ui/Row";
import { StateIndicator } from "../ui/State";

/** A connector in one level's column: a vertical passing through, or the row's own tee, or elbow when it's the last child. */
export type Line = "pass" | "tee" | "ell" | undefined;

/** The tree's connector lines left of a row, one column per level. */
export function Lines({ lines }: { lines?: Line[] }) {
  if (!lines?.length) return null;
  return (
    <span className="ms-lines" aria-hidden="true">
      {lines.map(
        (l, k) =>
          l && (
            // biome-ignore lint/suspicious/noArrayIndexKey: the index is the level, which is the column
            <span key={k} className={`ms-line ${l}`} style={{ "--k": k } as CSSProperties} />
          ),
      )}
    </span>
  );
}

/** A space's row in the navigator's tree modes: its state dot, its name, its caret, its offline mark and ⋯. */
export function SpaceRow({
  space: s,
  open,
  openSpace,
  pin,
  menuFor,
  caret,
  lines,
  trailing,
  refresh,
  depth,
  raised,
  dnd,
}: {
  space: Space;
  /** The open space's id, whose row is selected. */
  open?: string;
  openSpace: (s: Space) => void;
  /** A double click pins the space. */
  pin?: (s: Space) => void;
  menuFor: SpaceActions["menuFor"];
  /** The expand caret, right after the name. */
  caret?: ReactNode;
  /** The tree's connector lines to the left of the row. */
  lines?: Line[];
  /** Extra controls after the offline mark. */
  trailing?: ReactNode;
  /** Reads the spaces again after the row's check marks the space viewed; without it, no check shows (only with What's new on). */
  refresh?: () => Promise<void>;
} & Pick<RowProps, "depth" | "raised" | "dnd">) {
  return (
    <Row
      depth={depth}
      raised={raised}
      dnd={dnd}
      selected={s.id === open}
      color={s.color}
      onOpen={() => openSpace(s)}
      onDoubleOpen={pin && (() => pin(s))}
      actions={
        <>
          {caret}
          <OfflineMark host={s.offlineHost} />
          {trailing}
          {s.newUpdates && refresh && (
            <IconButton
              name="check"
              label={`Mark ${s.name} viewed`}
              className="ghost"
              tabIndex={-1}
              onClick={() =>
                void markSeen(s.id)
                  .catch(() => {})
                  .then(refresh)
              }
            />
          )}
        </>
      }
      menu={menuFor(s)}
      icons={
        <>
          <Lines lines={lines} />
          {s.needsYou ? (
            <NeedsYouMark />
          ) : (
            <span className="ms-icon">
              <StateIndicator state={s.state} dot />
            </span>
          )}
        </>
      }
    >
      {s.name}
    </Row>
  );
}
