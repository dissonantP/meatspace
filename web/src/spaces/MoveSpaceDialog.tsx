import { type CSSProperties, type ReactNode, useState } from "react";
import { errorText } from "../api";
import { useExpanded } from "../navigator/expansion";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { StateIndicator } from "../ui/State";
import { ErrorState } from "../ui/StatePatterns";
import { moveSpace, type Space, type Spaces } from "./spaces";
import "../ui/tree.css";

const COLLAPSED_KEY = "meatspace.moveDialogCollapsed";

export type MoveSpaceDialogProps = {
  spaces: Spaces;
  space: Space;
  /** Gets the new parent, once the space is under it. */
  onMoved: (parent: string) => void;
  onClose: () => void;
};

/**
 * Moves a space under another: every space as a tree, where the space itself, its subspaces and its
 * current parent can't be picked.
 */
export function MoveSpaceDialog({ spaces, space, onMoved, onClose }: MoveSpaceDialogProps) {
  const [picked, setPicked] = useState<Space>();
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string>();
  // Everything starts open, so what's remembered (across openings) is what was collapsed.
  const { expanded: collapsed, setOpen: setCollapsed } = useExpanded(COLLAPSED_KEY, []);

  const move = async (to: Space) => {
    setMoving(true);
    setError(undefined);
    try {
      await moveSpace(space.id, to.id);
      onMoved(to.id);
    } catch (e) {
      setError(errorText(e));
      setMoving(false);
    }
  };

  /** `s` and the spaces below it; `within` the moved space (it or an ancestor is), they can't be picked. */
  const rows = (s: Space, depth: number, inMoved = false): ReactNode[] => {
    const within = inMoved || s.id === space.id;
    const isParent = s.id === space.parent;
    const kids = spaces.childrenOf(s.id);
    const isOpen = !collapsed.has(s.id);
    return [
      <div key={s.id} className="ms-tree-item" style={{ "--depth": depth } as CSSProperties}>
        <Row
          disabled={within || isParent}
          selected={s.id === picked?.id}
          onOpen={() => setPicked(s)}
          icons={
            <>
              {kids.length ? (
                <IconButton
                  name={isOpen ? "down" : "right"}
                  label={`${isOpen ? "Collapse" : "Expand"} ${s.name}`}
                  aria-expanded={isOpen}
                  className="ghost"
                  onClick={() => setCollapsed(s.id, isOpen)}
                />
              ) : (
                <span className="ms-icon" />
              )}
              <span className="ms-icon">
                <StateIndicator state={s.state} dot />
              </span>
            </>
          }
          actions={isParent && <span className="ms-tree-current">current parent</span>}
        >
          {s.name}
        </Row>
      </div>,
      ...(isOpen ? kids : []).flatMap((c) => rows(c, depth + 1, within)),
    ];
  };

  const [home] = spaces.spaces ?? [];
  return (
    <Dialog
      title={`Move ${space.name}`}
      primary={moving ? "Moving…" : picked ? `Move into ${picked.name}` : "Move"}
      primaryDisabled={!picked || moving}
      onPrimary={() => picked && void move(picked)}
      onClose={onClose}
    >
      <div className="ms-tree">{home && rows(home, 0)}</div>
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
