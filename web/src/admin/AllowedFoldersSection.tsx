import { AllowedFoldersSetting } from "@meatspace/shared";
import { useState } from "react";
import { errorText, putJson } from "../api";
import { FolderBrowser } from "../folders/FolderBrowser";
import { FolderField } from "../folders/FolderField";
import { homeFolders } from "../folders/folders";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Icon } from "../ui/Icon";
import { InfoCard } from "../ui/InfoCard";
import { Row } from "../ui/Row";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { Panel } from "./Panel";

const URL = "/api/settings/allowed-folders";
const parse = (body: unknown) => AllowedFoldersSetting.parse(body);

/** Admin › Allowed folders: the extra folders agents on this machine may work in, saved at once as they change. */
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
    <Panel>
      {error ? (
        <ErrorState message={error} onRetry={refresh} />
      ) : !list ? (
        <LoadingState />
      ) : (
        <>
          <InfoCard label="Allowed folders">
            Agents on this machine may work in these folders and the folders under them, besides the projects folder and
            the spaces folder. Type a path (~ is your home folder) or browse from home.
          </InfoCard>
          <div className="ms-whole-rows">
            {list.folders.map((f) => (
              <Row key={f} icons={<Icon name="dir" />} title={f} onOpen={() => setRemoving(f)}>
                {f}
              </Row>
            ))}
          </div>
          <FolderField
            key={list.folders.length}
            label="Add folder"
            placeholder="Type or paste a path, e.g. ~/Desktop/projects"
            onCommit={add}
            error={saveError ?? ""}
            onBrowse={() => setBrowsing(true)}
          />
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
