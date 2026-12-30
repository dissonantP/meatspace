import { useEffect } from "react";
import { linkedParts } from "../linked/address";
import type { FilesPlace } from "../route";
import { NoSite } from "../site/CreateSite";
import type { Space } from "../spaces/spaces";
import { Segmented } from "../ui/Segmented";
import { AllFiles } from "./AllFiles";
import { Docs } from "./Docs";
import { isFilesStart, loadFilesPlace, saveFilesPlace } from "./filesState";
import "./files.css";

type View = FilesPlace["view"];
const VIEWS: { value: View; label: string }[] = [
  { value: "docs", label: "Docs" },
  { value: "site", label: "Site" },
  { value: "all", label: "All" },
];

/** Which of the space's files the Files tab shows: Docs (markdown only), Site (the site folder) or All. */
type PickerProps = { place: FilesPlace; onPlace: (p: FilesPlace) => void; noSite: boolean };

function FilesViewPicker({ place, onPlace, noSite }: PickerProps) {
  const views = noSite ? VIEWS.filter((v) => v.value !== "site") : VIEWS;
  return <Segmented label="Files" segments={views} value={place.view} onChange={(view) => onPlace({ view })} small />;
}

/**
 * A space's Files tab: its docs, its site folder (No site, with Create site, if it has none), or
 * everything in its folder. The view picker leads the tab's first row, over what it picks.
 */
export function Files({
  space,
  place,
  onPlace: setPlace,
  openElsewhere,
  onChange,
}: {
  space: Space;
  place: FilesPlace;
  onPlace: (p: FilesPlace, replace?: boolean) => void;
  /** Opens a doc in another space, where a link leads. */
  openElsewhere: (space: string, doc: string) => void;
  /** After Create site. */
  onChange: () => void;
}) {
  const onPlace = (p: FilesPlace, replace?: boolean) => {
    saveFilesPlace(space.id, p);
    setPlace(p, replace);
  };
  // Coming back to a space, the tab opens where it was left, unless the URL names a place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on opening the space
  useEffect(() => {
    const saved = loadFilesPlace(space.id);
    if (saved && isFilesStart(place)) setPlace(saved, true);
  }, [space.id]);
  // A place that came from the URL (links, back and forward) is remembered too.
  useEffect(() => {
    if (!isFilesStart(place)) saveFilesPlace(space.id, place);
  }, [space.id, place]);
  // A linked space's site is made on its own Meatspace.
  const noSite = !!linkedParts(space.id) && !space.siteFolder;
  const picker = <FilesViewPicker place={place} onPlace={onPlace} noSite={noSite} />;
  const rootName = space.folder?.split("/").pop() || space.name;
  if (place.view === "site" && !space.siteFolder && !noSite)
    return (
      <div className="ms-files-none">
        <div className="ms-docs-head">{picker}</div>
        <NoSite space={space} onCreated={onChange} />
      </div>
    );
  const { view } = place;
  return view !== "docs" ? (
    <AllFiles
      space={space.id}
      {...(view === "site" && space.siteFolder
        ? { base: space.siteFolder, rootName: space.siteFolder.split("/").pop() as string, topLabel: "Site" }
        : { rootName, topLabel: "All files" })}
      picker={picker}
      file={place.file}
      onOpenFile={(file) => onPlace(file ? { view, file } : { view })}
      onOpenDoc={(doc) => onPlace({ view: "docs", doc })}
    />
  ) : (
    <Docs
      space={space.id}
      rootName={rootName}
      picker={picker}
      place={place}
      onPlace={onPlace}
      openElsewhere={openElsewhere}
    />
  );
}
