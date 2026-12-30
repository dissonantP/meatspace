import { SpacesRootSetting } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { errorText, putJson } from "../api";
import { HostFolderBrowser } from "../folders/FolderBrowser";
import { FolderField } from "../folders/FolderField";
import { meatspaceHost } from "../meatspaceHost";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { Panel } from "./Panel";

const ROOT_URL = "/api/settings/spaces-root";
const parse = (body: unknown) => SpacesRootSetting.parse(body);

export const SPACES_FOLDER_ABOUT = "New spaces get their own folders here. Existing spaces keep theirs.";

/** Admin › General's spaces folder. */
export function SpacesFolderSection() {
  return (
    <Panel title="Spaces folder" about={SPACES_FOLDER_ABOUT}>
      <SpacesFolderField />
    </Panel>
  );
}

/**
 * Where new spaces' own folders are made (also first run's, with `aside` to say so there): picked in the folder
 * browser and saved at once, or typed and saved when the field is left.
 */
export function SpacesFolderField({ aside }: { aside?: ReactNode }) {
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
          aside={aside}
        />
      )}
      {saveError && <ErrorState message={saveError} />}
      {browsing && (
        <HostFolderBrowser host={meatspaceHost()} onChoose={(p) => void choose(p)} onClose={() => setBrowsing(false)} />
      )}
    </>
  );
}
