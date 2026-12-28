import { HostId, type HostInfo, type HostSettings, type MachineLevel } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { isMeatspaceHost } from "../meatspaceHost";
import type { SaveState } from "../ui/autosave";
import { useAutosavedFile } from "../ui/autosave";
import { DeleteButton } from "../ui/ConfirmDelete";
import { Dialog, type DialogAction } from "../ui/Dialog";
import { RadioOptions, TextArea, TextField } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { CheckPanel } from "./CheckPanel";
import {
  FOLDERS,
  getHost,
  type HostDraft,
  newHostDraft,
  saveHost,
  setLevel,
  settingsOf,
  toHostDraft,
  type Way,
  wayOf,
  withPrefix,
} from "./hosts";
import { CLIENT, MachineStatus, MaySleep, SitesAddress, ToCopy } from "./MachineStatus";
import { useMachines } from "./machines";
import { splitWords } from "./shellWords";

type Props = {
  /** The host to show, or none for Add host. */
  host?: HostInfo;
  onDelete: (host: HostInfo) => void;
  onClose: () => void;
};

/** A host's dialog, or Add host's: how it connects, with that way's settings and how it's doing. */
export function HostDialog({ host, onDelete, onClose }: Props) {
  /** The host as it was last added or switched here. */
  const [saved, setSaved] = useState<HostInfo>();
  const shown = saved ?? host;
  // One reached by a command is done once added; one with a client may still need it installed.
  if (!shown) return <AddHost onAdded={(h) => (h.client ? setSaved(h) : onClose())} onClose={onClose} />;
  if (isMeatspaceHost(shown.name)) return <LocalHost host={shown} onClose={onClose} />;
  // The folders it had are what its client is offered.
  const switched = (h: HostInfo) => setSaved(h.roots.length ? h : { ...h, roots: shown.roots });
  // Loaded afresh after a switch.
  return <EditHost key={wayOf(shown)} host={shown} onSwitched={switched} onDelete={onDelete} onClose={onClose} />;
}

/** The machine Meatspace runs on, which has nothing to set. */
const LocalHost = ({ host, onClose }: { host: HostInfo; onClose: () => void }) => (
  <Dialog title={host.name} onClose={onClose}>
    <fieldset className="ms-field ms-host-roots">
      <legend>{FOLDERS}</legend>
      {host.roots.map((r) => (
        <div key={r}>
          <Icon name="dir" />
          <code>{r}</code>
        </div>
      ))}
    </fieldset>
    <CheckPanel host={host} />
  </Dialog>
);

/** Saves settings that don't save as they're typed: a new host, or a switch of how one connects. */
function useSave(onSaved: (host: HostInfo) => void) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const save = async (name: string, settings: HostSettings, add = false) => {
    setSaving(true);
    setError(undefined);
    try {
      onSaved(await saveHost(name, settings, add));
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };
  return { save, saving, error, clearError: () => setError(undefined) };
}

function AddHost({ onAdded, onClose }: { onAdded: (host: HostInfo) => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const [way, setWay] = useState<Way>("client");
  const [draft, setDraft] = useState(newHostDraft);
  const { save, saving, error, clearError } = useSave(onAdded);
  const settings = settingsOf(way, draft);
  const badName = !!name && !HostId.safeParse(name).success;
  const pick = (next: Way) => {
    clearError();
    setWay(next);
  };
  return (
    <Dialog
      title="Add host"
      primary={saving ? "Adding…" : "Add"}
      primaryDisabled={saving || !name || badName || !settings}
      onPrimary={() => settings && void save(name, settings, true)}
      onClose={onClose}
    >
      <TextField
        label="Name"
        required
        // Lower case, as phones start a field with a capital.
        autoCapitalize="none"
        spellCheck={false}
        invalid={badName}
        value={name}
        onChange={(e) => setName(e.target.value.trim().toLowerCase())}
      />
      <HowItConnects way={way} onChange={pick} />
      <WayFields way={way} name={name} draft={draft} onChange={setDraft} />
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}

type EditProps = Required<Props> & { onSwitched: (host: HostInfo) => void };

/**
 * A host other than this machine. Its settings save as they're typed. The other way of connecting is a draft of its
 * own until it's saved, so picking the first way again, or closing, leaves the host as it was.
 */
function EditHost({ host, onSwitched, onDelete, onClose }: EditProps) {
  const way = wayOf(host);
  const { file, draft, setDraft, loadError, state, reload, flush } = useAutosavedFile({
    load: () => getHost(host.name),
    // Only a valid draft is saved.
    save: (d: HostDraft) => saveHost(host.name, settingsOf(way, d) as HostSettings),
    toDraft: toHostDraft,
    valid: (d) => !!settingsOf(way, d),
  });
  const machines = useMachines();
  const machine = machines.value?.machines.find((m) => m.name === host.name);
  /** The settings of the other way, while it's picked. */
  const [other, setOther] = useState<HostDraft>();
  const { save, saving, error, clearError } = useSave(onSwitched);
  const level = useLevel(host.name);
  /**
   * A client's command to reach, while it's typed: saved only on leaving the field, as Meatspace dials what's saved,
   * and dropping the old connection stops the agents there.
   */
  const [typed, setTyped] = useState<string>();
  /** Takes what's typed into the draft, which it returns. */
  const commit = () => {
    if (!draft || typed === undefined) return draft;
    const next = withPrefix(draft, typed);
    setTyped(undefined);
    setDraft(next);
    return next;
  };
  /** Saves what waits. */
  const saveNow = () => {
    commit();
    return flush();
  };
  const otherWay: Way = way === "client" ? "command" : "client";
  const settings = other && settingsOf(otherWay, other);
  const pick = (next: Way) => {
    clearError();
    if (next === way) return setOther(undefined);
    const now = commit();
    void flush();
    // A machine with the client says which folders it allows.
    setOther(now && { ...now, roots: machine?.folders?.join("\n") ?? (now.roots || host.roots.join("\n")) });
  };
  // Saved first, so the list behind shows the edit.
  const close = () => void saveNow().finally(onClose);
  const remove = () => void saveNow().finally(() => onDelete(file ?? host));
  const levelNow = level.picked ?? file?.level;
  /** Whether full access is picked but not confirmed yet. */
  const [confirming, setConfirming] = useState(false);
  const pickLevel = (next: MachineLevel) => (next === "full" ? setConfirming(true) : void level.pick(next));
  const picker = <LevelPicker level={levelNow} onPick={pickLevel} />;
  /** A switch is saved by hand. */
  const button: DialogAction = other
    ? {
        primary: saving ? "Saving…" : "Save",
        primaryDisabled: saving || !settings,
        onPrimary: () => settings && void save(host.name, settings),
      }
    : {};
  return (
    <>
      <Dialog
        title={host.name}
        onClose={close}
        {...button}
        footer={
          <>
            <DeleteButton onClick={remove} />
            {draft && !other && <SaveStatus state={level.withState(state)} />}
          </>
        }
      >
        {loadError ? (
          <ErrorState message={loadError} onRetry={reload} />
        ) : !draft || !file ? (
          <LoadingState />
        ) : (
          <>
            <HowItConnects way={other ? otherWay : way} onChange={pick} />
            {other ? (
              <>
                <SwitchNote name={host.name} way={otherWay} />
                <WayFields way={otherWay} name={host.name} draft={other} onChange={setOther} />
                {error && <ErrorState message={`Not saved: ${error}`} />}
              </>
            ) : way === "command" ? (
              <>
                <CommandFields draft={draft} onChange={setDraft} />
                <CheckPanel host={file} beforeCheck={flush} />
                {picker}
              </>
            ) : (
              <>
                <PrefixField
                  name={host.name}
                  draft={{ ...draft, prefix: typed ?? draft.prefix }}
                  onChange={(d) => setTyped(d.prefix)}
                  onBlur={commit}
                />
                {machines.error && <ErrorState message={machines.error} onRetry={machines.refresh} />}
                {machines.value && machine ? (
                  <MachineStatus
                    host={{ ...host, prefix: file.prefix }}
                    machine={machine}
                    installer={machines.value.installer}
                    beforeCheck={flush}
                    level={picker}
                  >
                    <MaySleep draft={draft} onChange={setDraft} failed={machine.commandFailed} />
                    <SitesAddress name={host.name} draft={draft} onChange={setDraft} />
                  </MachineStatus>
                ) : (
                  <>
                    {!machines.error && <LoadingState />}
                    {picker}
                  </>
                )}
              </>
            )}
          </>
        )}
      </Dialog>
      {confirming && (
        <Dialog
          title={`Give ${host.name} full access?`}
          narrow
          primary="Give full access"
          onPrimary={() => {
            setConfirming(false);
            void level.pick("full");
          }}
          onClose={() => setConfirming(false)}
        >
          <p className="ms-dialog-text">
            Its agents will be able to run commands on Meatspace's host. Only do this if you trust {host.name}{" "}
            completely.
          </p>
        </Dialog>
      )}
    </>
  );
}

/** What saving a switch to `way` does. */
function SwitchNote({ name, way }: { name: string; way: Way }) {
  if (way === "client")
    return (
      <p className="ms-dialog-text">
        After you save, spaces on {name} stop working until the client is installed there.
      </p>
    );
  return (
    <>
      <p className="ms-dialog-text">After you save, spaces on {name} need claude-agent-acp installed there.</p>
      <ToCopy label={`The client stays on ${name}. To remove it, run there`} text={`${CLIENT} uninstall`} />
    </>
  );
}

const LEVELS: { value: MachineLevel; label: string; about: string }[] = [
  { value: "isolated", label: "Isolated", about: "Can't send other agents anything, not even replies." },
  { value: "replies-only", label: "Replies only", about: "Can only answer agents that message them first." },
  {
    value: "chat-only",
    label: "Chat only",
    about:
      "Can message any agent, but can't use Meatspace's API. Other agents are told not to use it, run commands or change files for them, but that's an attempt, not a firewall.",
  },
  {
    value: "full",
    label: "Full access",
    about:
      "Can do everything agents on Meatspace's host can, including running commands there. If this machine is hacked, so is that one.",
  },
];

/** What the host's agents may do, once it's picked here: saved right away, and back to what it was if that fails. */
function useLevel(name: string) {
  const [picked, setPicked] = useState<MachineLevel>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const pick = async (next: MachineLevel) => {
    // One at a time, so the last one picked is the one that's kept.
    if (saving) return;
    setSaving(true);
    setError(undefined);
    setPicked(next);
    try {
      await setLevel(name, next);
    } catch (e) {
      setPicked(picked);
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  /** The other settings' saving, with this one's. */
  const withState = (state: SaveState): SaveState => ({
    ...state,
    saving: state.saving || saving,
    error: state.error ?? error,
    untouched: state.untouched && !picked,
  });
  return { picked, pick, withState };
}

type LevelPickerProps = { level: MachineLevel | undefined; onPick: (level: MachineLevel) => void };

const LevelPicker = ({ level, onPick }: LevelPickerProps) => (
  <RadioOptions
    label="What its agents can do"
    options={LEVELS}
    value={level ?? ""}
    onChange={(v) => onPick(v as MachineLevel)}
    stacked
  />
);

const WAYS = [
  { value: "client", label: "Meatspace client" },
  { value: "command", label: "Plain SSH" },
];

function HowItConnects({ way, onChange }: { way: Way; onChange: (way: Way) => void }) {
  return (
    <>
      <RadioOptions label="How it connects" options={WAYS} value={way} onChange={(v) => onChange(v as Way)} />
      {way === "command" && <p className="ms-dialog-text">Runs only Claude, and has no Sites.</p>}
    </>
  );
}

type FieldsProps = { draft: HostDraft; onChange: (d: HostDraft) => void };

/** The settings of a way that isn't saved yet. */
function WayFields({ way, name, draft, onChange }: FieldsProps & { way: Way; name: string }) {
  if (way === "command") return <CommandFields draft={draft} onChange={onChange} />;
  return (
    <>
      <PrefixField name={name} draft={draft} onChange={onChange} />
      <p className="ms-dialog-text">
        Meatspace connects with this and can't answer questions. For SSH, use a key, and connect once by hand first.
      </p>
    </>
  );
}

/** The prefix, all that a host with the client needs. */
const PrefixField = ({ name, draft, onChange, onBlur }: FieldsProps & { name: string; onBlur?: () => void }) => (
  <TextArea
    label={`Command to reach ${name || "it"}`}
    mono
    required
    autoCapitalize="none"
    spellCheck={false}
    placeholder="ssh myhost"
    aria-invalid={!splitWords(draft.prefix) || undefined}
    className="ms-lines"
    value={draft.prefix}
    onChange={(e) => onChange(withPrefix(draft, e.target.value))}
    onBlur={onBlur}
  />
);

/** The prefix, then the agent command, which follows the prefix until it's edited, then the folders. */
function CommandFields({ draft, onChange }: FieldsProps) {
  const field = (key: "prefix" | "command" | "roots", label: string, required = false) => (
    <TextArea
      label={label}
      mono
      required={required}
      autoCapitalize="none"
      spellCheck={false}
      // A command line with a quote left open.
      aria-invalid={(key !== "roots" && !splitWords(draft[key])) || undefined}
      className="ms-lines"
      value={draft[key]}
      onChange={(e) =>
        onChange(key === "prefix" ? withPrefix(draft, e.target.value) : { ...draft, [key]: e.target.value })
      }
    />
  );
  return (
    <>
      {field("prefix", "Command prefix")}
      {field("command", "Command", true)}
      {field("roots", `${FOLDERS}, one per line`, true)}
    </>
  );
}
