import type { LinkedMachine } from "@meatspace/shared";
import { useId } from "react";
import { LinkedList, type OpenLinked } from "../linked/LinkedList";
import type { Pin } from "../shell/pins";
import type { Spaces } from "../spaces/spaces";
import type { SpaceActions } from "../spaces/useSpaceActions";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { Segmented } from "../ui/Segmented";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { FilterBar } from "./FilterBar";
import { FolderTree } from "./FolderTree";
import { PinnedList } from "./PinnedList";
import { SearchField, SearchResults, useSpaceSearch } from "./SpaceSearch";
import type { AppPage, NavigatorState } from "./useNavigator";

export type NavigatorProps = {
  data: Spaces;
  /** The open space, marked in the list. */
  open?: string;
  /** The space and tab showing, marked in Pinned mode. */
  openPin?: Pin;
  /** The page of the App's own that's showing instead of a space. */
  page?: AppPage;
  /** The linked Meatspaces, and the space of one that's showing. */
  linked: LinkedMachine[];
  openedLinked?: OpenLinked;
  nav: Pick<
    NavigatorState,
    "mode" | "setMode" | "openSpace" | "openPage" | "openLinked" | "searchInput" | "expansion" | "filter" | "setFilter"
  >;
  actions: Pick<SpaceActions, "menuFor">;
};

/**
 * The mode toggle over the search, the tracker, the daily goals and the mode's list. Folders mode is the whole tree as an outline, narrowed by the
 * filter bar; Pinned mode lists the pins as rows, each with an unpin button. Typing in the search shows the
 * spaces that match instead.
 */
export function Navigator({ data, open, openPin, page, linked, openedLinked, nav, actions }: NavigatorProps) {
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
      <Row icons={<Icon name="board" />} onOpen={() => nav.openPage("tracker")} selected={page === "tracker"}>
        Tracker
      </Row>
      <Row icons={<Icon name="calendar" />} onOpen={() => nav.openPage("daily")} selected={page === "daily"}>
        Daily goals
      </Row>
      {nav.mode === "folders" && <FilterBar data={data} filter={nav.filter} setFilter={nav.setFilter} />}
      {search.searching ? (
        <div className="ms-nav-list">
          <SearchResults search={search} listId={listId} />
        </div>
      ) : nav.mode === "pinned" ? (
        <PinnedList data={data} open={openPin} openSpace={nav.openSpace} menuFor={actions.menuFor} />
      ) : (
        <FolderTree
          data={data}
          home={home}
          open={open}
          expansion={nav.expansion}
          filter={nav.filter}
          openSpace={nav.openSpace}
          menuFor={actions.menuFor}
        />
      )}
      {!search.searching && <LinkedList linked={linked} data={data} open={openedLinked} onOpen={nav.openLinked} />}
    </div>
  );
}
