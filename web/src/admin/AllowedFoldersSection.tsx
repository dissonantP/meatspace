import { AllowedFoldersSetting } from "@meatspace/shared";
import { useState } from "react";
import { errorText, putJson } from "../api";
import { FolderBrowser } from "../folders/FolderBrowser";
import { FolderField } from "../folders/FolderField";
import { homeFolders } from "../folders/folders";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { ListRow } from "./ListRow";
import { Panel } from "./Panel";

const URL = "/api/settings/allowed-folders";
const parse = (body: unknown) => AllowedFoldersSetting.parse(body);

/** Admin › General's allowed folders: the extra folders agents on this machine may work in, saved at once as they change. */
export function AllowedFoldersSection() {
  const { list, error, refresh } = useList(URL, parse);
  const [browsing, setBrowsing] = useState(false);
  const [removing, setRemoving] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const save = async (folders: string[]) => {
    setBrowsing(false);
    setRemoving(undefined);
    setSaveError(undefined);
    try {
      await putJson(URL, { folders });
      await refresh();
    } catch (e) {
      setSaveError(errorText(e));
    }
  };
  const add = (path: string) => list && path && void save([...list.folders, path]);
  return (
    <Panel
      title="Allowed folders"
      about="Folders agents on the main machine may also work in, subfolders included. The projects folder (normally ~/Projects) and the spaces folder are always allowed."
    >
      {error ? (
        <ErrorState message={error} onRetry={refresh} />
      ) : !list ? (
        <LoadingState />
      ) : (
        <>
          <FolderField
            key={list.folders.length}
            label="Add folder"
            placeholder="~/code"
            hint="~ is your home folder."
            onCommit={add}
            error={saveError ?? ""}
            onBrowse={() => setBrowsing(true)}
          />
          <div className="ms-whole-rows">
            {list.folders.map((f) => (
              <ListRow key={f} title={f} onOpen={() => setRemoving(f)} name={f} />
            ))}
          </div>
          {removing && (
            <ConfirmDelete
              name={removing}
              verb="Remove"
              onDelete={() => save(list.folders.filter((f) => f !== removing))}
              onClose={() => setRemoving(undefined)}
            />
          )}
        </>
      )}
      {browsing && (
        <FolderBrowser source={homeFolders} label="Home" onChoose={add} onClose={() => setBrowsing(false)} />
      )}
    </Panel>
  );
}
