import { AgentsAcross } from "@meatspace/shared";
import { useState } from "react";
import { z } from "zod";
import { errorText, putJson } from "../api";
import { Switch } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { Panel } from "./Panel";

const URL = "/api/settings/agents-across-machines";
const TITLE = "Other machines";
const parse = (body: unknown) => z.object({ from: AgentsAcross }).parse(body);

/** Whether agents on Meatspace's own machine may create agents on other machines; kept by the server. */
export function OtherMachinesPanel() {
  const { list, error, refresh } = useList(URL, parse);
  const [saveError, setSaveError] = useState<string>();
  const save = (from: AgentsAcross) => {
    setSaveError(undefined);
    void putJson(URL, { from })
      .catch((e) => setSaveError(errorText(e)))
      .finally(refresh);
  };
  if (error)
    return (
      <Panel title={TITLE}>
        <ErrorState message={error} onRetry={() => void refresh()} />
      </Panel>
    );
  if (!list) return null;
  return (
    <Panel title={TITLE}>
      <Switch
        label="Agents on Meatspace's host can create agents on other machines"
        checked={list.from === "from-here"}
        onChange={(on) => save(on ? "from-here" : "off")}
      />
      {saveError && <ErrorState message={saveError} />}
    </Panel>
  );
}
