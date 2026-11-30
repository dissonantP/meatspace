import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Dock } from "../shell/dock";
import type { Space, Spaces } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { Icon, IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { Segmented } from "../ui/Segmented";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { FolderTree } from "./FolderTree";
import { PinnedList } from "./PinnedList";
import { SpaceRow } from "./SpaceRow";
import { SearchField, SearchResults, useSpaceSearch } from "./SpaceSearch";
import type { NavigatorState } from "./useNavigator";
import { WhatsNew } from "./WhatsNew";
import "../ui/crumbs.css";

export type NavigatorProps = {
  data: Spaces;
  /** The pinned (docked) spaces, listed in Pinned mode. */
  dock: Pick<Dock, "ids" | "close">;
  /** The open space, marked in the list. */
  open?: string;
  nav: Pick<NavigatorState, "mode" | "setMode" | "root" | "setRoot" | "openSpace" | "searchInput" | "expansion">;
  actions: Pick<SpaceActions, "newSpace" | "menuFor">;
};

/**
 * The mode toggle, with What's new's count, over the search and the mode's list.
 * Columns mode: the root's ancestors as a breadcrumb, the root space raised below them, then its children. A chevron shows a space's
 * subspaces; opening a space that has some also makes it the root. Up goes to the root's parent.
 * Pinned mode lists the dock's spaces as rows, each with an unpin button.
 * The last row makes a new child of the root. Folders mode is the whole tree as an outline. Typing in the search shows the spaces that match instead.
 */
export function Navigator({ data, dock, open, nav, actions }: NavigatorProps) {
  const listId = useId();
  const search = useSpaceSearch(data.spaces ?? [], nav.openSpace);
  if (!data.spaces)
    return data.error ? <ErrorState message={data.error} onRetry={() => void data.refresh()} /> : <LoadingState />;
  // A root that's gone (deleted or moved away) falls back to Home.
  const [home] = data.spaces;
  const root = data.space(nav.root) ?? home;
  const waiting = data.whatsNew.length;

  return (
    <div className="ms-navigator">
      <div className="ms-nav-bar ms-nav-modes">
        <Segmented
          label="Navigator mode"
          segments={[
            { value: "columns", label: "Columns", icon: "columns" },
            { value: "folders", label: "Folders", icon: "dir" },
            { value: "whats-new", label: "What's new", icon: "inbox", ...(waiting ? { count: waiting } : {}) },
            { value: "pinned", label: "Pinned", icon: "pin" },
          ]}
          value={nav.mode}
          onChange={nav.setMode}
        />
      </div>
      <div className="ms-nav-bar">
        {nav.mode === "columns" && root.parent && (
          <IconButton name="up" label="Up" className="ghost" onClick={() => nav.setRoot(root.parent)} />
        )}
        <SearchField search={search} inputRef={nav.searchInput} listId={listId} />
      </div>
      {search.searching ? (
        <div className="ms-nav-list">
          <SearchResults search={search} listId={listId} />
        </div>
      ) : nav.mode === "whats-new" ? (
        <WhatsNew data={data} open={open} openSpace={nav.openSpace} />
      ) : nav.mode === "pinned" ? (
        <PinnedList data={data} dock={dock} open={open} openSpace={nav.openSpace} menuFor={actions.menuFor} />
      ) : nav.mode === "folders" ? (
        <FolderTree
          data={data}
          home={home}
          open={open}
          expansion={nav.expansion}
          openSpace={nav.openSpace}
          menuFor={actions.menuFor}
        />
      ) : (
        <SpaceList data={data} root={root} open={open} nav={nav} actions={actions} />
      )}
    </div>
  );
}

/**
 * The root's ancestors, each drilling there; nothing at Home. When they don't fit on the line, the far ones give way
 * to a "…" that drills to the nearest of them, so no crumb is cut in two.
 */
function RootCrumbs({ ancestors, setRoot }: { ancestors: Space[]; setRoot: NavigatorState["setRoot"] }) {
  const line = useRef<HTMLElement>(null);
  const [hidden, setHidden] = useState(0);
  // One more gives way each render until the line fits, keeping at least the root's parent.
  useLayoutEffect(() => {
    const el = line.current;
    if (el && el.scrollWidth > el.clientWidth && hidden < ancestors.length - 1) setHidden(hidden + 1);
  });
  // A new width starts over from the whole path.
  useEffect(() => {
    const el = line.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setHidden(0));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  if (!ancestors.length) return null;
  const nearestHidden = ancestors[hidden - 1];
  const shown = ancestors.slice(hidden);
  return (
    <nav ref={line} className="ms-crumbs ms-nav-crumbs" aria-label="Root's parent spaces">
      {nearestHidden && (
        <>
          <button type="button" title={nearestHidden.name} onClick={() => setRoot(nearestHidden.id)}>
            …
          </button>
          <span className="ms-crumbs-sep">/</span>
        </>
      )}
      {shown.map((a, i) => (
        <Fragment key={a.id}>
          {i > 0 && <span className="ms-crumbs-sep">/</span>}
          <button type="button" title={a.name} onClick={() => setRoot(a.id)}>
            {a.name}
          </button>
        </Fragment>
      ))}
    </nav>
  );
}

/** The root's ancestors, its row, then its children's, then New space. */
function SpaceList({ data, root, open, nav, actions }: Omit<NavigatorProps, "dock"> & { root: Space }) {
  const row = (s: Space, isRoot = false) => (
    <SpaceRow
      key={s.id}
      space={s}
      raised={isRoot}
      open={open}
      openSpace={nav.openSpace}
      menuFor={actions.menuFor}
      chevron={
        !isRoot &&
        s.children.length > 0 && (
          <IconButton name="right" label="Show subspaces" className="ghost" onClick={() => nav.setRoot(s.id)} />
        )
      }
    />
  );
  return (
    <>
      {/* Keyed by the root, so a new root shows from the top. */}
      <div className="ms-nav-list" key={nav.root ?? ""}>
        <RootCrumbs ancestors={data.ancestorsOf(root)} setRoot={nav.setRoot} />
        {row(root, true)}
        {data.childrenOf(root.id).map((s) => row(s))}
        <Row
          icons={
            <>
              <Icon name="plus" />
              <span className="ms-icon" />
            </>
          }
          muted
          onOpen={() => actions.newSpace(root.id)}
        >
          New space
        </Row>
      </div>
    </>
  );
}
