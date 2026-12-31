import { CLIENT_COMMAND as CLIENT, type HostInfo, type HostSettings, type MachineLevel } from "@meatspace/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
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
import { ConfirmFullAccess, LevelPicker } from "./LevelPicker";
import { MachineStatus, MaySleep, SitesAddress, ToCopy } from "./MachineStatus";
import { useMachines } from "./machines";
import { hostNameProblem } from "./names";
import { OwnLevels } from "./OwnLevels";
import { Panel } from "./Panel";
import { quoteProblem } from "./shellWords";

type Props = {
  /** The host to show, or none for Add host. */
  host?: HostInfo | undefined;
  /** None for one that can't be deleted by itself. */
  onDelete?: ((host: HostInfo) => void) | undefined;
  onClose: () => void;
  /** As the settings on the machine's own page, not a dialog. */
  page?: boolean;
  onAdded?: ((host: HostInfo) => void) | undefined;
};

/** A host's settings, or Add host's dialog: how it connects, with that way's settings and how it's doing. */
export function HostDialog({ host, onDelete, onClose, page, onAdded }: Props) {
  /** The host as it was last added or switched here. */
  const [saved, setSaved] = useState<HostInfo>();
  const shown = saved ?? host;
  // One reached by a command is done once added; one with a client may still need it installed.
  if (!shown) return <AddHost onAdded={(h) => (h.client ? (onAdded ?? setSaved)(h) : onClose())} onClose={onClose} />;
  if (isMeatspaceHost(shown.name)) return <LocalHost host={shown} page={page} onClose={onClose} />;
  // The folders it had are what its client is offered.
  const switched = (h: HostInfo) => {
    setSaved(h.roots.length ? h : { ...h, roots: shown.roots });
    // The page shows what's copied by how it's connected.
    if (page) onClose();
  };
  // Loaded afresh after a switch.
  return (
    <EditHost key={wayOf(shown)} host={shown} page={page} onSwitched={switched} onDelete={onDelete} onClose={onClose} />
  );
}

type FrameProps = {
  page: boolean | undefined;
  title: string;
  onClose: () => void;
  button?: DialogAction;
  footer?: ReactNode;
  /** On a page, drops what waits for `button`. */
  onCancel?: () => void;
  children: ReactNode;
};

/** The dialog around a host's settings, or the section of its page. */
function Frame({ page, title, onClose, button = {}, footer, onCancel, children }: FrameProps) {
  if (!page)
    return (
      <Dialog title={title} onClose={onClose} {...button} footer={footer}>
        {children}
      </Dialog>
    );
  return (
    <Panel title="Settings">
      <div className="ms-page-settings">
        {children}
        <div className="ms-page-actions">
          {footer}
          {button.primary && (
            <span className="ms-page-save">
              <button type="button" onClick={onCancel}>
                Cancel
              </button>
              <button type="button" className="primary" disabled={button.primaryDisabled} onClick={button.onPrimary}>
                {button.primary}
              </button>
            </span>
          )}
        </div>
      </div>
    </Panel>
  );
}

/** The machine Meatspace runs on, which has nothing to set. */
const LocalHost = ({ host, page, onClose }: { host: HostInfo; page: boolean | undefined; onClose: () => void }) => (
  <Frame page={page} title={host.name} onClose={onClose}>
    <p className="ms-dialog-text">
      The machine Meatspace runs on. To let agents here use more folders, add them in Admin › General, under Allowed
      folders.
    </p>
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
  </Frame>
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
  const badName = hostNameProblem(name);
  const pick = (next: Way) => {
    clearError();
    setWay(next);
  };
  return (
    <Dialog
      title="Add machine"
      primary={saving ? "Adding…" : "Add"}
      primaryDisabled={saving || !name || !!badName || !settings}
      onPrimary={() => settings && void save(name, settings, true)}
      onClose={onClose}
    >
      <TextField
        label="Name"
        hint="What you'll call this machine: lowercase letters, digits and dashes."
        required
        // Lower case, as phones start a field with a capital.
        autoCapitalize="none"
        spellCheck={false}
        error={badName}
        value={name}
        onChange={(e) => setName(e.target.value.trim().toLowerCase())}
      />
      <HowItConnects way={way} onChange={pick} />
      <WayFields way={way} name={name} draft={draft} onChange={setDraft} />
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}

type EditProps = Pick<Props, "onDelete" | "onClose" | "page"> & {
  host: HostInfo;
  onSwitched: (host: HostInfo) => void;
};

/**
 * A host other than this machine. Its settings save as they're typed. The other way of connecting is a draft of its
 * own until it's saved, so picking the first way again, or closing, leaves the host as it was.
 */
function EditHost({ host, page, onSwitched, onDelete, onClose }: EditProps) {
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
  const remove = onDelete && (() => void saveNow().finally(() => onDelete(file ?? host)));
  // A page is left without being closed, and without a field being left.
  const leave = useRef(saveNow);
  leave.current = saveNow;
  useEffect(() => () => void leave.current(), []);
  const levelNow = level.picked ?? file?.level;
  /** Whether full access is picked but not confirmed yet. */
  const [confirming, setConfirming] = useState(false);
  const pickLevel = (next: MachineLevel) => (next === "full" ? setConfirming(true) : void level.pick(next));
  const picker = (
    <>
      <LevelPicker level={levelNow} onPick={pickLevel} />
      <OwnLevels host={host.name} />
    </>
  );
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
      <Frame
        page={page}
        title={host.name}
        onClose={close}
        button={button}
        onCancel={() => setOther(undefined)}
        footer={
          <>
            {remove && <DeleteButton onClick={remove} />}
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
      </Frame>
      {confirming && (
        <ConfirmFullAccess
          name={host.name}
          host={host.name}
          onConfirm={() => {
            setConfirming(false);
            void level.pick("full");
          }}
          onClose={() => setConfirming(false)}
        />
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

const WAYS = [
  {
    value: "client",
    label: "Meatspace client",
    about: "A Meatspace program on that machine. You're given the command that installs it. Choose this if unsure.",
  },
  {
    value: "command",
    label: "Plain SSH",
    about: "Without that program. Runs only Claude, and can't show web pages agents make.",
  },
];

function HowItConnects({ way, onChange }: { way: Way; onChange: (way: Way) => void }) {
  return (
    <RadioOptions label="How it connects" options={WAYS} value={way} onChange={(v) => onChange(v as Way)} stacked />
  );
}

type FieldsProps = { draft: HostDraft; onChange: (d: HostDraft) => void };

/** The settings of a way that isn't saved yet. */
function WayFields({ way, name, draft, onChange }: FieldsProps & { way: Way; name: string }) {
  if (way === "command") return <CommandFields draft={draft} onChange={onChange} />;
  return <PrefixField name={name} draft={draft} onChange={onChange} />;
}

const REACH_HINT =
  "What goes before a command to run it there. It must connect without asking anything: set up an SSH key, and connect once by hand from the main machine first.";

/** The prefix, all that a host with the client needs. */
const PrefixField = ({ name, draft, onChange, onBlur }: FieldsProps & { name: string; onBlur?: () => void }) => (
  <TextArea
    label={`Command to reach ${name || "it"}`}
    hint={REACH_HINT}
    mono
    required
    autoCapitalize="none"
    spellCheck={false}
    placeholder="ssh user@host"
    error={quoteProblem(draft.prefix)}
    className="ms-lines"
    value={draft.prefix}
    onChange={(e) => onChange(withPrefix(draft, e.target.value))}
    onBlur={onBlur}
  />
);

/** The prefix, then the agent command, which follows the prefix until it's edited, then the folders. */
function CommandFields({ draft, onChange }: FieldsProps) {
  const field = (key: "prefix" | "command" | "roots", label: string, hint: string, required = false) => (
    <TextArea
      label={label}
      hint={hint}
      mono
      required={required}
      autoCapitalize="none"
      spellCheck={false}
      {...(key !== "roots" && { error: quoteProblem(draft[key]) })}
      className="ms-lines"
      value={draft[key]}
      onChange={(e) =>
        onChange(key === "prefix" ? withPrefix(draft, e.target.value) : { ...draft, [key]: e.target.value })
      }
    />
  );
  return (
    <>
      {field("prefix", "Command to reach it", REACH_HINT)}
      {field(
        "command",
        "Command that starts the agent",
        "Filled in from the command above. That machine needs claude-agent-acp installed and Claude logged in.",
        true,
      )}
      {field("roots", `${FOLDERS}, one per line`, "Full paths on that machine, starting with /.", true)}
    </>
  );
}
