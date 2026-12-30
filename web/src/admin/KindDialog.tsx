import {
  EnvironmentKind,
  type EnvironmentList,
  KindName,
  type MachineLevel,
  NAME_PLACEHOLDER,
} from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { errorText } from "../api";
import { deleteKind, saveKind } from "../environments";
import { meatspaceHost } from "../meatspaceHost";
import { ConfirmDelete, DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { Switch, TextArea, TextField } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { FOLDERS, lines, SLEEP_HINT, WAKE_HINT } from "./hosts";
import { LevelPicker } from "./LevelPicker";
import { joinWords, splitWords } from "./shellWords";

type Kind = EnvironmentList["kinds"][number];

const COMMANDS = [
  ["createCommand", "Create command"],
  ["prefix", "Command to reach it"],
  ["deleteCommand", "Delete command"],
] as const;
const EXAMPLES: Partial<Record<string, string>> = {
  createCommand: `vendor create ${NAME_PLACEHOLDER}`,
  prefix: `vendor exec ${NAME_PLACEHOLDER} --`,
  deleteCommand: `vendor delete ${NAME_PLACEHOLDER}`,
};
const HINTS: Partial<Record<CommandKey, string>> = {
  createCommand: `Creates the machine, and exits once it can run commands. ${NAME_PLACEHOLDER} is replaced with a name Meatspace picks.`,
  prefix: "What goes before a command to run it on that machine.",
  deleteCommand: "Deletes the machine. Must not ask for confirmation.",
  wakeCommand: WAKE_HINT,
  sleepCommand: SLEEP_HINT,
};
const POWER = [
  ["wakeCommand", "Wake command (optional)"],
  ["sleepCommand", "Sleep command (optional)"],
] as const;

type CommandKey = (typeof COMMANDS)[number][0] | (typeof POWER)[number][0];
type Draft = Record<CommandKey, string> & {
  name: string;
  folders: string;
  level: MachineLevel;
  claudeAccount: boolean;
  maySleep: boolean;
};

const toDraft = (kind?: Kind): Draft => ({
  name: kind?.name ?? "",
  createCommand: joinWords(kind?.createCommand ?? []),
  prefix: joinWords(kind?.prefix ?? []),
  deleteCommand: joinWords(kind?.deleteCommand ?? []),
  wakeCommand: joinWords(kind?.wakeCommand ?? []),
  sleepCommand: joinWords(kind?.sleepCommand ?? []),
  folders: kind?.folders.join("\n") ?? "",
  level: kind?.level ?? "replies-only",
  claudeAccount: kind?.claudeAccount ?? false,
  maySleep: kind?.maySleep ?? false,
});

/** An empty line is no command; an unclosed quote fails the check. */
const words = (line: string) => {
  const split = splitWords(line);
  return split?.length === 0 ? undefined : (split ?? [""]);
};

/** The kind the draft says, or why it isn't one. */
function read(draft: Draft) {
  const parsed = EnvironmentKind.safeParse({
    prefix: words(draft.prefix),
    createCommand: words(draft.createCommand),
    deleteCommand: words(draft.deleteCommand),
    folders: lines(draft.folders),
    level: draft.level,
    claudeAccount: draft.claudeAccount,
    ...(draft.maySleep && {
      maySleep: true,
      wakeCommand: words(draft.wakeCommand),
      sleepCommand: words(draft.sleepCommand),
    }),
  });
  if (parsed.success) return { kind: parsed.data };
  const [issue] = parsed.error.issues;
  const field = [...COMMANDS, ...POWER].find(([key]) => key === issue?.path[0])?.[1] ?? FOLDERS;
  return { problem: `${field}: ${issue?.message}` };
}

/** A kind of ephemeral environment: a name, the commands that make, reach and remove one, and what each gets. */
export function KindDialog({ kind, onClose }: { kind: Kind | undefined; onClose: () => void }) {
  const [draft, setDraft] = useState(() => toDraft(kind));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const shown = useRef<HTMLDivElement>(null);
  // The form is long: what's wrong with it has to be seen.
  useEffect(() => {
    if (error) shown.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const set = (change: Partial<Draft>) => {
    setError(undefined);
    setDraft({ ...draft, ...change });
  };

  const save = async () => {
    const name = KindName.safeParse(draft.name);
    if (!name.success) return setError(`Name: ${name.error.issues[0]?.message}`);
    const got = read(draft);
    if (!got.kind) return setError(got.problem);
    setSaving(true);
    try {
      await saveKind(name.data, got.kind, !kind);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };

  const command = ([key, label]: readonly [CommandKey, string], required = false) => (
    <TextArea
      key={key}
      label={`${label}, run on ${meatspaceHost()}`}
      placeholder={EXAMPLES[key]}
      hint={HINTS[key]}
      mono
      required={required}
      autoCapitalize="none"
      spellCheck={false}
      aria-invalid={!splitWords(draft[key]) || undefined}
      className="ms-lines"
      value={draft[key]}
      onChange={(e) => set({ [key]: e.target.value })}
    />
  );

  return (
    <>
      <Dialog
        title={kind ? kind.name : "Add kind"}
        primary={saving ? "Saving…" : "Save"}
        primaryDisabled={saving}
        onPrimary={() => void save()}
        onClose={onClose}
        footer={kind && <DeleteButton onClick={() => setRemoving(true)} />}
      >
        {!kind && (
          <TextField
            label="Name"
            hint="Shown in a new space's Host list."
            required
            value={draft.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        )}
        {COMMANDS.map((c) => command(c, true))}
        <Switch
          label={`Use ${meatspaceHost()}'s Claude account`}
          checked={draft.claudeAccount}
          onChange={(claudeAccount) => set({ claudeAccount })}
        />
        <TextArea
          label={`${FOLDERS}, one per line`}
          hint="Made on each new machine. ~ is its home folder."
          mono
          autoCapitalize="none"
          spellCheck={false}
          placeholder="~/meatspace"
          className="ms-lines"
          value={draft.folders}
          onChange={(e) => set({ folders: e.target.value })}
        />
        <LevelPicker level={draft.level} onPick={(level) => set({ level })} />
        <Switch label="It can sleep" checked={draft.maySleep} onChange={(maySleep) => set({ maySleep })} />
        {draft.maySleep && POWER.map((c) => command(c))}
        <div ref={shown}>{error && <ErrorState message={error} />}</div>
      </Dialog>
      {removing && kind && (
        <ConfirmDelete
          name={kind.name}
          onDelete={async () => {
            await deleteKind(kind.name);
            onClose();
          }}
          onClose={() => setRemoving(false)}
        />
      )}
    </>
  );
}
