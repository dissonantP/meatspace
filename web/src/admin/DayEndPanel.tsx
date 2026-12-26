import { DayEnd } from "@meatspace/shared";
import { useState } from "react";
import { errorText, putJson } from "../api";
import { Select } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { clock } from "../ui/time";
import { useList } from "../useList";
import { Panel } from "./Panel";

const URL = "/api/daily/day-end";
const parse = (body: unknown) => DayEnd.parse(body);
const HOURS = Array.from({ length: 24 }, (_, hour) => ({
  value: String(hour),
  label: hour ? clock(new Date(2026, 0, 1, hour)) : "Midnight",
}));

/** When a day of the daily goals ends; kept by the server. */
export function DayEndPanel() {
  const { list, error, refresh } = useList(URL, parse);
  const [saveError, setSaveError] = useState<string>();
  const save = (hour: number) => {
    setSaveError(undefined);
    void putJson(URL, { hour })
      .catch((e) => setSaveError(errorText(e)))
      .finally(refresh);
  };
  if (error) return <ErrorState message={error} onRetry={() => void refresh()} />;
  if (!list) return null;
  return (
    <Panel title="Daily goals">
      <Select label="A day ends at" options={HOURS} value={String(list.hour)} onChange={(v) => save(Number(v))} />
      {saveError && <ErrorState message={saveError} />}
    </Panel>
  );
}
