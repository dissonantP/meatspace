import { AgentsAcross } from "@meatspace/shared";
import { useState } from "react";
import { z } from "zod";
import { errorText, putJson } from "../api";
import { RadioOptions } from "../ui/Field";
import { InfoCard } from "../ui/InfoCard";
import { ErrorState } from "../ui/StatePatterns";
import { useList } from "../useList";
import { Panel } from "./Panel";

const URL = "/api/settings/agents-across-machines";
const TITLE = "Other machines";
const parse = (body: unknown) => z.object({ from: AgentsAcross }).parse(body);
const OPTIONS: { value: AgentsAcross; label: string }[] = [
  { value: "off", label: "No" },
  { value: "from-here", label: "Only from Meatspace's machine" },
  { value: "from-anywhere", label: "From any machine" },
];

/** Which agents may create agents on other machines; kept by the server. */
export function OtherMachinesPanel() {
  const { list, error, refresh } = useList(URL, parse);
  const [saveError, setSaveError] = useState<string>();
  const save = (from: string) => {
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
    <Panel
      title={TITLE}
      aside={
        <InfoCard label={TITLE}>
          With "From any machine", a hacked machine can start agents on Meatspace's machine too. Choose it only if you
          trust all your machines.
        </InfoCard>
      }
    >
      <RadioOptions
        label="Agents can create agents on other machines"
        options={OPTIONS}
        value={list.from}
        onChange={save}
        stacked
      />
      {saveError && <ErrorState message={saveError} />}
    </Panel>
  );
}
