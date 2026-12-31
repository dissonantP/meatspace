import { type CSSProperties, useState } from "react";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { Glyph } from "../ui/Icon";
import { Row } from "../ui/Row";
import { StateIndicator } from "../ui/State";
import { ErrorState } from "../ui/StatePatterns";
import { TreeCaret, TreeKeys } from "../ui/TreeItem";
import { useTree } from "../ui/tree";
import { machineOf } from "./machine";
import { moveSpace, type Space, type Spaces } from "./spaces";
import "../ui/tree.css";

const OPEN_KEY = "meatspace.moveDialogOpen";

export type MoveSpaceDialogProps = {
  spaces: Spaces;
  space: Space;
  /** Gets the new parent, once the space is under it. */
  onMoved: () => void;
  onClose: () => void;
};

/**
 * Moves a space under another, or to the root of its machine: every space as a tree, where the space itself, its
 * subspaces and its current parent can't be picked.
 */
export function MoveSpaceDialog({ spaces, space, onMoved, onClose }: MoveSpaceDialogProps) {
  /** The space picked, or null for the root. */
  const [picked, setPicked] = useState<Space | null>();
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string>();
  const move = async (to: Space | null) => {
    setMoving(true);
    setError(undefined);
    try {
      await moveSpace(space.id, to?.id ?? null);
      onMoved();
    } catch (e) {
      setError(errorText(e));
      setMoving(false);
    }
  };

  /** `s` and the spaces below it; `within` the moved space (it or an ancestor is), they can't be picked. */
  const below = (s: Space, depth: number, inMoved = false): { s: Space; depth: number; within: boolean }[] => {
    const within = inMoved || s.id === space.id;
    return [{ s, depth, within }, ...spaces.childrenOf(s.id).flatMap((c) => below(c, depth + 1, within))];
  };
  const all = (spaces.spaces ?? []).filter((s) => !s.parent).flatMap((s) => below(s, 0));
  const tree = useTree(
    all.map(({ s, depth }) => ({ id: s.id, depth })),
    { reveal: [space.id], storageKey: OPEN_KEY },
  );

  const row = ({ s, depth, within }: (typeof all)[number]) => {
    const isParent = s.id === space.parent;
    const open = tree.open(s.id);
    const setOpen = (to: boolean) => tree.setOpen(s.id, to);
    return (
      <TreeKeys
        key={s.id}
        open={open}
        onToggle={setOpen}
        className="ms-tree-item"
        style={{ "--depth": depth } as CSSProperties}
      >
        <Row
          disabled={within || isParent}
          selected={s.id === picked?.id}
          onOpen={() => setPicked(s)}
          icons={
            <>
              <TreeCaret name={s.name} open={open} onToggle={setOpen} />
              <span className="ms-icon">
                <StateIndicator state={s.state} dot />
              </span>
            </>
          }
          actions={isParent && <span className="ms-tree-current">current</span>}
        >
          {s.name}
        </Row>
      </TreeKeys>
    );
  };

  const root = `the root of ${machineOf(space)}`;
  // Where it is now, which the tree doesn't show for a space beside Home whose parent is on another machine.
  const now = spaces
    .ancestorsOf(space)
    .map((s) => s.name)
    .join(" / ");

  return (
    <Dialog
      title={`Move ${space.name}`}
      primary={moving ? "Moving…" : picked ? `Move into ${picked.name}` : picked === null ? `Move to ${root}` : "Move"}
      primaryDisabled={picked === undefined || moving}
      onPrimary={() => picked !== undefined && void move(picked)}
      onClose={onClose}
    >
      <p className="ms-dialog-text">{now ? `Now under ${now}.` : "Now at the root."}</p>
      <div className="ms-tree">
        <Row
          disabled={!space.parent}
          selected={picked === null}
          onOpen={() => setPicked(null)}
          icons={
            <>
              <span className="ms-tree-caret" />
              <span className="ms-icon">
                <Glyph name="server" />
              </span>
            </>
          }
          actions={!space.parent && <span className="ms-tree-current">current</span>}
        >
          {root[0]?.toUpperCase() + root.slice(1)}
        </Row>
        {all.filter(({ s }) => tree.shown.has(s.id)).map(row)}
      </div>
      {picked === null && (
        <p className="ms-dialog-text">At the root it has no manager, and Home's summaries and usage leave it out.</p>
      )}
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
