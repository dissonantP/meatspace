import type { CSSProperties, ReactNode } from "react";
import { OfflineMark } from "../spaces/HostOffline";
import type { Space } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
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
  menuFor,
  caret,
  lines,
  trailing,
  depth,
  raised,
}: {
  space: Space;
  /** The open space's id, whose row is selected. */
  open?: string;
  openSpace: (s: Space) => void;
  menuFor: SpaceActions["menuFor"];
  /** The expand caret, right after the name. */
  caret?: ReactNode;
  /** The tree's connector lines to the left of the row. */
  lines?: Line[];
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
          {caret}
          <OfflineMark host={s.offlineHost} />
          {trailing}
        </>
      }
      menu={menuFor(s)}
      icons={
        <>
          <Lines lines={lines} />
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
