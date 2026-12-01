import { imageType, isDocName } from "@meatspace/shared";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { Icon, IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { Crumbs } from "./Crumbs";
import { ancestors, downloadFile, join, useFolderEntries } from "./docs";
import { FileView } from "./FileView";
import { TreeSide } from "./TreeSide";
import { useNarrow } from "./useNarrow";
import "../ui/tree.css";

type Props = {
  space: string;
  /** The folder it shows, in the space's folder: the whole of it by default. */
  base?: string;
  /** What the top of the folder is called. */
  rootName: string;
  /** The back arrow's label, where it stands for the top. */
  topLabel: string;
  /** The Docs/Site/All picker: it heads the tree, and an open file's crumbs while the two take turns. */
  picker: ReactNode;
  /** The file open in the viewer, if any. */
  file?: string;
  onOpenFile: (path?: string) => void;
  /** Opens a markdown file as a doc. */
  onOpenDoc: (name: string) => void;
};

/**
 * Files › All (or Site): everything in the space's folder (or its site folder) as a tree, each folder
 * opening in place, beside the open file (taking turns with it when the tab is narrow). A doc opens
 * in Docs; any other file in the plain viewer. Paths are from the space's folder either way.
 */
export function AllFiles({ space, base = "", rootName, topLabel, picker, file, onOpenFile, onOpenDoc }: Props) {
  const { ref, narrow } = useNarrow();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(file ? ancestors(file) : []));
  // A file opened from elsewhere (a link, the URL) shows in its folder.
  useEffect(() => {
    if (file) setExpanded((e) => new Set([...e, ...ancestors(file)]));
  }, [file]);
  // Bumped to load every shown folder's entries again.
  const [loaded, setLoaded] = useState(0);
  const toggle = (dir: string) =>
    setExpanded((e) => new Set(e.has(dir) ? [...e].filter((d) => d !== dir) : [...e, dir]));
  const openFolder = (dir: string) => {
    if (dir !== base) setExpanded((e) => new Set([...e, ...ancestors(dir), dir]));
    onOpenFile();
  };
  // The crumbs start at the top of what it shows.
  const inBase = (path: string) => (base ? path.slice(base.length + 1) : path);
  const tree = { space, expanded, open: file, onToggle: toggle, onOpenFile, onOpenDoc };
  return (
    <div className="ms-docs-view">
      <div ref={ref} className="ms-docs" data-show={file ? "page" : "tree"}>
        <TreeSide alone={!file} className="ms-files-side">
          {(collapse) => (
            <nav className="ms-docs-tree" aria-label="Files">
              <div className="ms-docs-head">
                {picker}
                <span className="ms-docs-new">
                  <IconButton
                    name="reset"
                    label="Refresh files"
                    className="ghost"
                    onClick={() => setLoaded((n) => n + 1)}
                  />
                  {collapse}
                </span>
              </div>
              <FolderEntries key={loaded} {...tree} dir={base} depth={0} />
            </nav>
          )}
        </TreeSide>
        {file && (
          <section className="ms-docs-page">
            <FileView
              space={space}
              path={file}
              crumbs={
                <Crumbs
                  name={inBase(file)}
                  rootName={rootName}
                  narrow={!!narrow}
                  picker={narrow ? picker : undefined}
                  topLabel={topLabel}
                  onOpen={(dir) => openFolder(dir ? join(base, dir) : base)}
                />
              }
            />
          </section>
        )}
      </div>
    </div>
  );
}

type TreeProps = Pick<Props, "space" | "onOpenFile" | "onOpenDoc"> & {
  open?: string;
  expanded: ReadonlySet<string>;
  onToggle: (dir: string) => void;
};

function FolderEntries({ dir, depth, ...tree }: TreeProps & { dir: string; depth: number }) {
  const { space, open, expanded, onToggle, onOpenFile, onOpenDoc } = tree;
  const { list, error, refresh } = useFolderEntries(space, dir);
  const at = { "--depth": depth } as CSSProperties;
  const state = error ? (
    <ErrorState message={error} onRetry={() => void refresh()} />
  ) : !list ? (
    <LoadingState />
  ) : !list.length ? (
    <EmptyState label={depth ? "Empty folder" : "No files"} />
  ) : undefined;
  if (state)
    return (
      <div className="ms-tree-item" style={at}>
        {state}
      </div>
    );
  return list?.map((e) => {
    const path = join(dir, e.name);
    const isOpen = e.folder && expanded.has(path);
    const doc = !e.folder && e.name.endsWith(".md") && isDocName(path.slice(0, -3));
    return (
      <div key={e.name}>
        <div className="ms-tree-item" style={at}>
          <Row
            icons={
              <>
                {e.folder ? (
                  <IconButton
                    name={isOpen ? "down" : "right"}
                    label={`${isOpen ? "Collapse" : "Expand"} ${e.name}`}
                    aria-expanded={isOpen}
                    className="ghost"
                    tabIndex={-1}
                    onClick={() => onToggle(path)}
                  />
                ) : (
                  <span className="ms-icon" />
                )}
                <Icon name={e.folder ? "dir" : doc ? "page" : imageType(e.name) ? "image" : "code"} />
              </>
            }
            selected={path === open}
            menu={
              e.folder
                ? undefined
                : [{ label: "Download", icon: "download", onSelect: () => downloadFile(space, path) }]
            }
            {...(e.folder
              ? { onOpen: () => onToggle(path), expanded: isOpen }
              : { onOpen: () => (doc ? onOpenDoc(path.slice(0, -3)) : onOpenFile(path)) })}
          >
            {e.name}
          </Row>
        </div>
        {isOpen && <FolderEntries {...tree} dir={path} depth={depth + 1} />}
      </div>
    );
  });
}
