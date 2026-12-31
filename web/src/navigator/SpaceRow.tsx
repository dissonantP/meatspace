import type { CSSProperties, ReactNode } from "react";
import { usePins } from "../shell/pins";
import { OfflineMark } from "../spaces/HostOffline";
import { MachineMark } from "../spaces/MachineMark";
import { markSeen, type Space } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { Glyph, IconButton } from "../ui/Icon";
import { NeedsYouMark } from "../ui/NeedsYouMark";
import { Row, type RowProps } from "../ui/Row";
import { StateIndicator } from "../ui/State";

/** A connector in one level's column: a vertical passing through, or the row's own tee, or elbow when it's the last child. */
export type Line = "pass" | "tee" | "ell" | undefined;

/** The tree's connector lines left of a row, one column per level. */
export function Lines({ lines }: { lines?: Line[] }) {
  if (!lines?.length) return null;
  return (
    <span className="ms-tree-lines" aria-hidden="true">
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
  menuFor,
  afterName,
  lines,
  trailing,
  refresh,
  depth,
  raised,
  dnd,
  machineNamed,
  marksPin,
}: {
  space: Space;
  /** The open space's id, whose row is selected. */
  open?: string;
  openSpace: (s: Space) => void;
  menuFor: SpaceActions["menuFor"];
  /** Right after the name: the expand caret, or a pin's tab. */
  afterName?: ReactNode;
  /** The tree's connector lines to the left of the row. */
  lines?: Line[];
  /** Extra controls after the offline mark. */
  trailing?: ReactNode;
  /** Reads the spaces again after the row's check marks the space viewed; without it, no check shows (only with What's new on). */
  refresh?: () => Promise<void>;
  /** The row is under its machine's name, so it needs no mark of it. */
  machineNamed?: boolean;
  /** Shows that the space has a pin. */
  marksPin?: boolean;
} & Pick<RowProps, "depth" | "raised" | "dnd">) {
  const pinned = usePins().hasSpace(s) && marksPin;
  return (
    <Row
      depth={depth}
      raised={raised}
      dnd={dnd}
      selected={s.id === open}
      color={s.color}
      onOpen={() => openSpace(s)}
      actions={
        <>
          {afterName}
          <OfflineMark host={s.offlineHost} asleep={s.asleepHost} />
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
      menuHeading={s.name}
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
          {!machineNamed && <MachineMark space={s} />}
          {pinned && (
            <span className="ms-pin-mark" role="img" aria-label="Pinned">
              <Glyph name="pin" />
            </span>
          )}
        </>
      }
    >
      {s.name}
    </Row>
  );
}
