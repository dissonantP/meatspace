import { useState } from "react";
import { z } from "zod";
import { errorText, putJson } from "../api";
import { Switch } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { Panel } from "./Panel";

const URL = "/api/settings/resume-after-limit";
const parse = (body: unknown) => z.object({ enabled: z.boolean() }).parse(body);

/** Whether agents the usage limit cut off are resumed once it resets; kept by the server. */
export function UsageLimitPanel() {
  const { list, error, refresh } = useList(URL, parse);
  const [saveError, setSaveError] = useState<string>();
  const save = (enabled: boolean) => {
    setSaveError(undefined);
    void putJson(URL, { enabled })
      .catch((e) => setSaveError(errorText(e)))
      .finally(refresh);
  };
  if (error) return <ErrorState message={error} onRetry={() => void refresh()} />;
  if (!list) return null;
  return (
    <Panel title="Usage limit">
      <Switch label="Resume cut-off agents when it resets" checked={list.enabled} onChange={save} />
      {saveError && <ErrorState message={saveError} />}
    </Panel>
  );
}
