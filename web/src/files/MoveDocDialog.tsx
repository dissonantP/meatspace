import { type CSSProperties, type ReactNode, useState } from "react";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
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

  const row = (folder: string, depth: number): ReactNode => (
    <div key={folder} className="ms-tree-item" style={{ "--depth": depth } as CSSProperties}>
      <Row
        disabled={folder === from || inMoved(folder)}
        selected={folder === picked}
        onOpen={() => setPicked(folder)}
        icons={<Icon name="dir" />}
        actions={folder === from && <span className="ms-tree-current">current</span>}
      >
        {folder ? leaf(folder) : rootName}
      </Row>
    </div>
  );
  const below = (folder: string, depth: number): ReactNode[] =>
    folders
      .filter((f) => parentOf(f) === folder)
      .sort((a, b) => leaf(a).localeCompare(leaf(b)))
      .flatMap((f) => [row(f, depth), ...below(f, depth + 1)]);

  return (
    <Dialog
      narrow
      title={`Move ${leaf(entry.name)}`}
      primary={moving ? "Moving…" : "Move here"}
      primaryDisabled={picked === undefined || moving}
      onPrimary={() => picked !== undefined && void submit(picked)}
      onClose={onClose}
    >
      <div className="ms-tree">
        {row("", 0)}
        {below("", 1)}
      </div>
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
