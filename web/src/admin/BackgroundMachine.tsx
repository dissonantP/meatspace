import type { BackgroundMachine } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { isMeatspaceHost, meatspaceHost } from "../meatspaceHost";
import { Select } from "../ui/Field";
import { InfoCard } from "../ui/InfoCard";
import { ErrorState } from "../ui/StatePatterns";
import { Panel } from "./Panel";
import { putBackgroundMachine } from "./reporting";

const INFO =
  "Meatspace's own work with an agent CLI: summaries, briefings, space descriptions, daily goals, reviews of how a machine's files differ, color schemes and telling whether a space needs you. It runs on the login and plan of the machine picked.";

type Props = {
  value: BackgroundMachine;
  onChanged: () => unknown;
};

/** A machine as an option: its name, which stays as it is written. */
const optionName = (name: string) => (isMeatspaceHost(name) ? "The main machine" : name);

/** Whether there's a machine to pick besides Meatspace's own, or one is picked. */
const hasChoice = ({ host, machines }: BackgroundMachine) => machines.length > 1 || host !== meatspaceHost();

/** The background work's machine as a panel of its own; only shown once there's a choice to make. */
export function BackgroundMachinePanel(props: Props) {
  if (!hasChoice(props.value)) return null;
  return (
    <Panel title="Background work" aside={<InfoCard label="Background work">{INFO}</InfoCard>}>
      <BackgroundMachinePicker {...props} />
    </Panel>
  );
}

/** Which machine does Meatspace's background work, with who then reads the chats and why it can't work now. */
export function BackgroundMachinePicker({ value, onChanged }: Props) {
  const [error, setError] = useState<string>();
  const { host, machines, problem } = value;
  if (!hasChoice(value)) return null;
  const pick = async (to: string) => {
    setError(undefined);
    try {
      await putBackgroundMachine(to);
      await onChanged();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const options = machines.map(({ name, no }) => ({
    value: name,
    label: optionName(name) + (no ? ` (${no})` : ""),
    disabled: !!no,
  }));
  // One that was picked and has no client any more.
  if (!machines.some((m) => m.name === host)) options.push({ value: host, label: host, disabled: true });
  return (
    <div className="ms-defaults">
      <Select label="Background work on" options={options} value={host} onChange={(to) => void pick(to)} />
      <p className="ms-dialog-text">
        Another machine picked here is sent your chats from every machine. Agents on it can read them.
      </p>
      {problem && <ErrorState message={`${problem}. Nothing is written until that changes.`} />}
      {error && <ErrorState message={error} />}
    </div>
  );
}
