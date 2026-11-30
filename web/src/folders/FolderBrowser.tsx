import { type CSSProperties, Fragment, type ReactNode, useEffect, useMemo, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { type FolderSource, hostFolders, useFolders } from "./folders";
import "../ui/crumbs.css";
import "../ui/tree.css";

/** A folder's own name: the last part of its path. */
const nameOf = (path: string) => path.split("/").filter(Boolean).at(-1) ?? "/";

/** The folders from `root` down to `path`, each as its full path. */
function chain(path: string, root: string): string[] {
  const below = path.slice(root.length).split("/").filter(Boolean);
  return [root, ...below.map((_, i) => `${root.replace(/\/$/, "")}/${below.slice(0, i + 1).join("/")}`)];
}

export type FolderBrowserProps = {
  /** Where its folders come from; keep it the same while it's open. */
  source: FolderSource;
  /** The first crumb, for the roots, e.g. the host's name; without it, the crumbs start at the root. */
  label?: string;
  /** Whether a folder can be chosen; any can without it. */
  choosable?: (path: string) => boolean;
  /** Gets the chosen folder's full path. */
  onChoose: (path: string) => void;
  onClose: () => void;
};

/** The folder browser on a host, from its roots (the folders agents may work in). */
export function HostFolderBrowser({ host, ...props }: { host: string } & Omit<FolderBrowserProps, "source" | "label">) {
  const source = useMemo(() => hostFolders(host), [host]);
  return <FolderBrowser source={source} label={host} {...props} />;
}

/**
 * Picks a folder. The breadcrumb is the picked folder's path, from the label (or the root) down; a
 * crumb lists that folder. Its subfolders expand in place. A source with one root starts in it.
 */
export function FolderBrowser({ source, label, choosable = () => true, onChoose, onClose }: FolderBrowserProps) {
  const folders = useFolders(source);
  /** The folder listed at the top; the roots when undefined. */
  const [top, setTop] = useState<string>();
  const [picked, setPicked] = useState<string>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const go = (path?: string) => {
    setTop(path);
    setPicked(path);
    setExpanded(new Set());
    if (path === undefined || !folders.has(path)) void folders.load(path);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: loads the roots once, when it opens.
  useEffect(() => {
    void folders.load().then((roots) => {
      const only = roots?.folders.length === 1 ? roots.folders[0] : undefined;
      if (only) go(only);
    });
  }, []);

  const toggle = (path: string) => {
    const next = new Set(expanded);
    if (!next.delete(path)) {
      next.add(path);
      if (!folders.has(path)) void folders.load(path);
    }
    setExpanded(next);
  };

  /** A state pattern indented to line up with the names at `depth`. */
  const note = (depth: number, state: ReactNode) => (
    <div className="ms-tree-item" style={{ "--depth": depth } as CSSProperties}>
      {state}
    </div>
  );

  const row = (path: string, depth: number, raised = false) => (
    <Fragment key={path}>
      <div className="ms-tree-item" style={{ "--depth": depth } as CSSProperties}>
        <Row
          raised={raised}
          selected={path === picked && choosable(path)}
          onOpen={() => setPicked(path)}
          icons={
            raised ? (
              <span className="ms-icon" />
            ) : (
              <IconButton
                name={expanded.has(path) ? "down" : "right"}
                label={expanded.has(path) ? `Collapse ${nameOf(path)}` : `Expand ${nameOf(path)}`}
                aria-expanded={expanded.has(path)}
                className="ghost"
                onClick={() => toggle(path)}
              />
            )
          }
        >
          <span title={path}>{nameOf(path)}</span>
        </Row>
      </div>
      {!raised && expanded.has(path) && subfolders(path, depth + 1)}
    </Fragment>
  );

  /** The folder's subfolders at `depth` (the roots without a path), or the state they're in. */
  const subfolders = (path: string | undefined, depth: number) => {
    const loaded = folders.get(path);
    if (!loaded) return note(depth, <LoadingState />);
    if ("error" in loaded)
      return note(depth, <ErrorState message={loaded.error} onRetry={() => void folders.load(path)} />);
    if (!loaded.listing.folders.length) return note(depth, <EmptyState label="No folders" />);
    return loaded.listing.folders.map((f) => row(f, depth));
  };

  const root = picked && folders.rootOf(picked);
  const canChoose = picked !== undefined && choosable(picked);
  return (
    <Dialog
      title="Pick a folder"
      primary={canChoose ? `Choose ${nameOf(picked)}` : "Choose"}
      primaryDisabled={!canChoose}
      onPrimary={() => onChoose(picked as string)}
      onClose={onClose}
    >
      <nav className="ms-crumbs" aria-label="Folder path">
        {label === undefined ? null : root ? (
          <button type="button" onClick={() => go()}>
            {label}
          </button>
        ) : (
          <span aria-current="location">{label}</span>
        )}
        {picked &&
          root &&
          chain(picked, root).map((path, i, all) => (
            <Fragment key={path}>
              {(label !== undefined || i > 0) && <span className="ms-crumbs-sep">/</span>}
              {i < all.length - 1 ? (
                <button type="button" title={path} onClick={() => go(path)}>
                  {nameOf(path)}
                </button>
              ) : (
                <span aria-current="location" title={path}>
                  {nameOf(path)}
                </span>
              )}
            </Fragment>
          ))}
      </nav>
      <div className="ms-tree">
        {top !== undefined && row(top, 0, true)}
        {subfolders(top, 0)}
      </div>
    </Dialog>
  );
}
