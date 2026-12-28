import "./shell.css";
import { isDocName } from "@meatspace/shared";
import { useMemo } from "react";
import { Chat } from "../chat/Chat";
import { useReplies } from "../replies/store";
import { type FilesPlace, href } from "../route";
import { OpenFileContext } from "../space/openFile";
import { noSpaceMessage, useSpaces } from "../spaces/spaces";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { ConnectionLost } from "./ConnectionLost";
import { useServerNotice } from "./serverNotice";
import { useSpaceLink } from "./spaceLink";

/**
 * `/s/<id>?embed=1`: one space's chat and composer filling a frame, with none of the App's chrome (top bar,
 * navigator, space header, tabs, status bar). It keeps the chat's own behaviour, and the page still reloads itself
 * after a deploy (useServerNotice). Links to the rest of the App open in the top window (Link, openFile here).
 */
export function Embed({ space: id, onError }: { space: string; onError: (e: unknown) => void }) {
  const spaces = useSpaces(onError);
  const notice = useServerNotice(spaces.lost);
  useSpaceLink({ view: "space", space: id, embed: true }, spaces);
  // No bottom bar here to read the settings, and so the reply theme.
  useReplies();
  const found = spaces.match(id);
  const space = spaces.space(found.found === "one" ? found.id : id);
  const openFile = useMemo(
    () => (target: string, path: string) => {
      const place: FilesPlace =
        path.endsWith(".md") && isDocName(path.slice(0, -3))
          ? { view: "docs", doc: path.slice(0, -3) }
          : { view: "all", file: path };
      window.open(href({ view: "space", space: target, tab: "files", files: place }), "_top");
    },
    [],
  );
  return (
    <div className="ms ms-embed">
      <ConnectionLost notice={notice} routeTo={(space) => ({ view: "space", space })} />
      <OpenFileContext.Provider value={openFile}>
        {space ? (
          <Chat
            key={space.id}
            space={space}
            onChange={spaces.refresh}
            spaceOf={spaces.space}
            routeTo={(s) => ({ view: "space", space: s })}
          />
        ) : spaces.error ? (
          <ErrorState message={spaces.error} onRetry={() => void spaces.refresh()} />
        ) : !spaces.spaces ? (
          <LoadingState />
        ) : (
          <ErrorState message={noSpaceMessage(spaces.match(id))} />
        )}
      </OpenFileContext.Provider>
    </div>
  );
}
