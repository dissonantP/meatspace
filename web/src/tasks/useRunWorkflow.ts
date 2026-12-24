import { useState } from "react";
import { errorText, postJson } from "../api";
import { navigate } from "../route";

/** Run now: sends a workflow to the space's agent, and goes to the chat where it runs. */
export function useRunWorkflow(spaceId: string) {
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string>();
  const run = async (id: string) => {
    setRunning(true);
    setRunError(undefined);
    try {
      await postJson(`/api/spaces/${encodeURIComponent(spaceId)}/workflows/${encodeURIComponent(id)}/run`, {});
      navigate({ view: "space", space: spaceId, tab: "chat" });
    } catch (e) {
      setRunError(errorText(e));
    }
    setRunning(false);
  };
  return { run, running, runError };
}
