import type { ReactNode } from "react";
import { IconButton } from "../ui/Icon";
import { ancestors, leaf } from "./docs";

/**
 * The way up from a doc or folder: the top of the docs (named `rootName`, or a back arrow to the
 * tree where the two take turns), then each folder above it. `picker`, if given, leads the row.
 */
export function Crumbs({
  name,
  rootName,
  narrow,
  picker,
  topLabel = "All docs",
  onOpen,
}: {
  name: string;
  rootName: string;
  narrow: boolean;
  picker?: ReactNode;
  /** The back arrow's label, where it stands for the top. */
  topLabel?: string;
  onOpen: (folder: string) => void;
}) {
  return (
    <nav className="ms-doc-crumbs" aria-label="Folders">
      {picker}
      {narrow ? (
        <IconButton name="back" label={topLabel} className="ghost" onClick={() => onOpen("")} />
      ) : (
        <button type="button" onClick={() => onOpen("")}>
          {rootName}
        </button>
      )}
      {ancestors(name).map((f, i) => (
        <span key={f}>
          {(i > 0 || !narrow) && <span className="ms-crumbs-sep">/</span>}
          <button type="button" onClick={() => onOpen(f)}>
            {leaf(f)}
          </button>
        </span>
      ))}
    </nav>
  );
}
