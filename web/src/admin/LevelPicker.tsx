import type { MachineLevel } from "@meatspace/shared";
import { RadioOptions } from "../ui/Field";

const LEVELS: { value: MachineLevel; label: string; about: string }[] = [
  { value: "isolated", label: "Isolated", about: "Can't send other agents anything, not even replies." },
  { value: "replies-only", label: "Replies only", about: "Can only answer agents that message them first." },
  {
    value: "chat-only",
    label: "Chat only",
    about:
      "Can message any agent, and use Meatspace's API only for their own space and those under it. Other agents are told not to use it, run commands or change files for them, but that's an attempt, not a firewall.",
  },
  {
    value: "full",
    label: "Full access",
    about:
      "Can do everything agents on Meatspace's host can, including running commands there. If this machine is hacked, so is that one.",
  },
];

type LevelPickerProps = { level: MachineLevel | undefined; onPick: (level: MachineLevel) => void };

export const LevelPicker = ({ level, onPick }: LevelPickerProps) => (
  <RadioOptions
    label="What its agents can do"
    options={LEVELS}
    value={level ?? ""}
    onChange={(v) => onPick(v as MachineLevel)}
    stacked
  />
);
