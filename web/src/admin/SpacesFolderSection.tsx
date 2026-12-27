import { SpacesRootSetting } from "@meatspace/shared";
import { useState } from "react";
import { errorText, putJson } from "../api";
import { HostFolderBrowser } from "../folders/FolderBrowser";
import { FolderField } from "../folders/FolderField";
import { meatspaceHost } from "../meatspaceHost";
import { InfoCard } from "../ui/InfoCard";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { Panel } from "./Panel";

const ROOT_URL = "/api/settings/spaces-root";
const parse = (body: unknown) => SpacesRootSetting.parse(body);

/** Admin › Spaces folder. */
export function SpacesFolderSection() {
  return (
    <Panel>
      <SpacesFolderField />
    </Panel>
  );
}

/**
 * Where new spaces' own folders are made (also first run's), with a card saying so: picked in the folder
 * browser and saved at once, or typed and saved when the field is left.
 */
export function SpacesFolderField() {
  const { list: root, error, refresh } = useList(ROOT_URL, parse);
  const [browsing, setBrowsing] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const choose = async (path: string) => {
    setBrowsing(false);
    setSaveError(undefined);
    try {
      await putJson(ROOT_URL, { path });
      await refresh();
    } catch (e) {
      setSaveError(errorText(e));
    }
  };
  return (
    <>
      {error ? (
        <ErrorState message={error} onRetry={refresh} />
      ) : !root ? (
        <LoadingState />
      ) : (
        <FolderField
          label="Spaces folder"
          path={root.path}
          onCommit={(path) => void choose(path)}
          invalid={!!saveError}
          onBrowse={() => setBrowsing(true)}
          aside={
            <InfoCard label="Spaces folder">
              The folder where new spaces get their own folders. Existing spaces keep theirs.
            </InfoCard>
          }
        />
      )}
      {saveError && <ErrorState message={saveError} />}
      {browsing && (
        <HostFolderBrowser host={meatspaceHost()} onChoose={(p) => void choose(p)} onClose={() => setBrowsing(false)} />
      )}
    </>
  );
}
