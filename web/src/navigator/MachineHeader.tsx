import type { ReactNode } from "react";
import { IconButton } from "../ui/Icon";
import { NeedsYouMark } from "../ui/NeedsYouMark";
import { Row, type RowProps } from "../ui/Row";
import { StateIndicator } from "../ui/State";

/**
 * The row a machine's part of the tree begins with: it closes and opens the part, or, where it's a space (`space`),
 * opens that, its caret closing the part.
 */
export function MachineHeader({
  name,
  open,
  onToggle,
  actions,
  muted,
  dnd,
  space,
}: {
  name: string;
  open: boolean;
  onToggle: () => void;
  actions?: ReactNode;
  space?: Pick<RowProps, "onOpen" | "selected" | "menu" | "menuHeading">;
} & Pick<RowProps, "muted" | "dnd">) {
  return (
    <Row
      raised
      muted={muted}
      dnd={dnd}
      onOpen={onToggle}
      expanded={space ? undefined : open}
      {...space}
      // The state dot's slot, so the name lines up with a space's; the caret follows it, as a space's does.
      icons={<span className="ms-icon" />}
      actions={
        <>
          <IconButton
            name={open ? "down" : "right"}
            label={`${open ? "Collapse" : "Expand"} ${name}`}
            aria-expanded={open}
            className="ghost ms-nav-caret"
            tabIndex={-1}
            onClick={onToggle}
          />
          {actions}
        </>
      }
    >
      {name}
    </Row>
  );
}

type Inside = { state: string; needsYou?: boolean; unread?: boolean };

/** What a closed part still has to say of the spaces in it, the most pressing of it. */
export function PartMark({ spaces }: { spaces: Inside[] }) {
  if (spaces.some((s) => s.needsYou)) return <NeedsYouMark />;
  const state =
    (["blocked", "crashed", "working"] as const).find((state) => spaces.some((s) => s.state === state)) ??
    (spaces.some((s) => s.unread || s.state === "new") ? "new" : undefined);
  return state ? <StateIndicator state={state} dot /> : null;
}
