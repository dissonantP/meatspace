import { useId } from "react";
import type { Dock } from "../shell/dock";
import type { Spaces } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { Segmented } from "../ui/Segmented";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { FilterBar } from "./FilterBar";
import { FolderTree } from "./FolderTree";
import { PinnedList } from "./PinnedList";
import { SearchField, SearchResults, useSpaceSearch } from "./SpaceSearch";
import type { NavigatorState } from "./useNavigator";

export type NavigatorProps = {
  data: Spaces;
  /** The pinned (docked) spaces, listed in Pinned mode; a double click on a row pins it. */
  dock: Pick<Dock, "ids" | "close" | "pin">;
  /** The open space, marked in the list. */
  open?: string;
  nav: Pick<NavigatorState, "mode" | "setMode" | "openSpace" | "searchInput" | "expansion" | "filter" | "setFilter">;
  actions: Pick<SpaceActions, "menuFor">;
};

/**
 * The mode toggle over the search and the mode's list. Folders mode is the whole tree as an outline, narrowed by the
 * filter bar; Pinned mode lists the dock's spaces as rows, each with an unpin button. Typing in the search shows the
 * spaces that match instead.
 */
export function Navigator({ data, dock, open, nav, actions }: NavigatorProps) {
  const listId = useId();
  const search = useSpaceSearch(data.spaces ?? [], nav.openSpace);
  if (!data.spaces)
    return data.error ? <ErrorState message={data.error} onRetry={() => void data.refresh()} /> : <LoadingState />;
  const [home] = data.spaces;

  return (
    <div className="ms-navigator">
      <div className="ms-nav-bar ms-nav-modes">
        <Segmented
          label="Navigator mode"
          segments={[
            { value: "folders", label: "Folders", icon: "dir" },
            { value: "pinned", label: "Pinned", icon: "pin" },
          ]}
          value={nav.mode}
          onChange={nav.setMode}
        />
      </div>
      <div className="ms-nav-bar">
        <SearchField search={search} inputRef={nav.searchInput} listId={listId} />
      </div>
      {nav.mode === "folders" && <FilterBar data={data} filter={nav.filter} setFilter={nav.setFilter} />}
      {search.searching ? (
        <div className="ms-nav-list">
          <SearchResults search={search} listId={listId} />
        </div>
      ) : nav.mode === "pinned" ? (
        <PinnedList data={data} dock={dock} open={open} openSpace={nav.openSpace} menuFor={actions.menuFor} />
      ) : (
        <FolderTree
          data={data}
          home={home}
          open={open}
          expansion={nav.expansion}
          filter={nav.filter}
          openSpace={nav.openSpace}
          pin={(s) => dock.pin(s.id)}
          menuFor={actions.menuFor}
        />
      )}
    </div>
  );
}
