import type { MachineLevel } from "@meatspace/shared";
import { Dialog } from "../ui/Dialog";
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
      "Can do everything agents on the main machine can, including running commands there. If this machine is hacked, so is that one.",
  },
];

export const levelName = (level: MachineLevel) => LEVELS.find((l) => l.value === level)?.label ?? level;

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

type SpaceLevelPickerProps = {
  /** The space's own; without one it has its machine's. */
  level: MachineLevel | undefined;
  host: string;
  machineLevel: MachineLevel;
  onPick: (level: MachineLevel | undefined) => void;
};

/** LevelPicker for one space: its machine's level or one of its own, explained only for the one picked. */
export const SpaceLevelPicker = ({ level, host, machineLevel, onPick }: SpaceLevelPickerProps) => (
  <RadioOptions
    label="What its agent can do"
    options={[
      { value: "", label: `Same as ${host} (${levelName(machineLevel)})` },
      ...LEVELS.map(({ about, ...l }) => (l.value === level ? { ...l, about } : l)),
    ]}
    value={level ?? ""}
    onChange={(v) => onPick((v || undefined) as MachineLevel | undefined)}
    stacked
  />
);

type ConfirmFullAccessProps = {
  /** What gets it: a machine or a space. */
  name: string;
  /** The machine that has to be trusted. */
  host: string;
  onConfirm: () => void;
  onClose: () => void;
};

export const ConfirmFullAccess = ({ name, host, onConfirm, onClose }: ConfirmFullAccessProps) => (
  <Dialog title={`Give ${name} full access?`} narrow primary="Give full access" onPrimary={onConfirm} onClose={onClose}>
    <p className="ms-dialog-text">
      {name === host ? "Its agents" : "Its agent"} will be able to run commands on the main machine. Only do this if you
      trust {host} completely.
    </p>
  </Dialog>
);
