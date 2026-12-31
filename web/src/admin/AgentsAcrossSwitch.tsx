import { AgentsAcross } from "@meatspace/shared";
import { useState } from "react";
import { z } from "zod";
import { errorText, putJson } from "../api";
import { Switch } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { useList } from "../useList";

const URL = "/api/settings/agents-across-machines";
const parse = (body: unknown) => z.object({ from: AgentsAcross }).parse(body);

/** Whether agents on the main machine may create agents on other machines; kept by the server. */
export function AgentsAcrossSwitch() {
  const { list, error, refresh } = useList(URL, parse);
  const [saveError, setSaveError] = useState<string>();
  const save = (from: AgentsAcross) => {
    setSaveError(undefined);
    void putJson(URL, { from })
      .catch((e) => setSaveError(errorText(e)))
      .finally(refresh);
  };
  if (error) return <ErrorState message={error} onRetry={() => void refresh()} />;
  if (!list) return null;
  return (
    <>
      <Switch
        label="Agents on the main machine can create agents on other machines and linked Meatspaces"
        checked={list.from === "from-here"}
        onChange={(on) => save(on ? "from-here" : "off")}
      />
      {saveError && <ErrorState message={saveError} />}
    </>
  );
}
