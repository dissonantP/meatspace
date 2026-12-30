import { type CSSProperties, useState } from "react";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { TreeCaret, TreeKeys } from "../ui/TreeItem";
import { useTree } from "../ui/tree";
import type { Entry } from "./DocTreeRows";
import { join, leaf, parentOf } from "./docs";
import "../ui/tree.css";

/**
 * Moves a doc or a docs folder into another folder, or to the top: every docs folder as a tree, where
 * the one it's in can't be picked, nor a folder being moved or anything in it.
 */
export function MoveDocDialog({
  entry,
  folders,
  rootName,
  move,
  onClose,
}: {
  entry: Entry;
  /** Every docs folder. */
  folders: string[];
  /** What the top of the docs is called: the space's folder. */
  rootName: string;
  /** Moves it to its whole new name; its failure shows here. */
  move: (to: string) => Promise<void>;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string>();
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string>();
  const from = parentOf(entry.name);
  const inMoved = (f: string) => entry.kind === "folder" && (f === entry.name || f.startsWith(`${entry.name}/`));

  const submit = async (to: string) => {
    setMoving(true);
    setError(undefined);
    try {
      await move(join(to, leaf(entry.name)));
    } catch (e) {
      setError(errorText(e));
      setMoving(false);
    }
  };

  const below = (folder: string, depth: number): { id: string; depth: number }[] => [
    { id: folder, depth },
    ...folders
      .filter((f) => f && parentOf(f) === folder)
      .sort((a, b) => leaf(a).localeCompare(leaf(b)))
      .flatMap((f) => below(f, depth + 1)),
  ];
  const all = below("", 0);
  const tree = useTree(all, { reveal: [from] });

  const row = ({ id: folder, depth }: (typeof all)[number]) => {
    const name = folder ? leaf(folder) : rootName;
    const open = tree.open(folder);
    const setOpen = (to: boolean) => tree.setOpen(folder, to);
    return (
      <TreeKeys
        key={folder}
        open={open}
        onToggle={setOpen}
        className="ms-tree-item"
        style={{ "--depth": depth } as CSSProperties}
      >
        <Row
          disabled={folder === from || inMoved(folder)}
          selected={folder === picked}
          onOpen={() => setPicked(folder)}
          icons={
            <>
              <TreeCaret name={name} open={open} onToggle={setOpen} />
              <Icon name="dir" />
            </>
          }
          actions={folder === from && <span className="ms-tree-current">current</span>}
        >
          {name}
        </Row>
      </TreeKeys>
    );
  };

  return (
    <Dialog
      narrow
      title={`Move ${leaf(entry.name)}`}
      primary={moving ? "Moving…" : "Move here"}
      primaryDisabled={picked === undefined || moving}
      onPrimary={() => picked !== undefined && void submit(picked)}
      onClose={onClose}
    >
      <div className="ms-tree">{all.filter(({ id }) => tree.shown.has(id)).map(row)}</div>
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
