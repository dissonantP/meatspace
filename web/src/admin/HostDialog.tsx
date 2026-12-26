import { HostId, type HostInfo, type HostSettings, LOCAL_HOST } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { useAutosavedFile } from "../ui/autosave";
import { DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { RadioOptions, TextArea, TextField } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { CheckPanel } from "./CheckPanel";
import {
  clientSettings,
  FOLDERS,
  fromHostDraft,
  getHost,
  type HostDraft,
  newHostDraft,
  saveHost,
  toHostDraft,
  withPrefix,
} from "./hosts";
import { MachineDialog } from "./MachineDialog";
import { splitWords } from "./shellWords";

type Props = {
  /** The host to show, or none for Add host. */
  host?: HostInfo;
  onDelete: (host: HostInfo) => void;
  onClose: () => void;
};

/**
 * A host's dialog: Add host creates one; one reached by a command saves as you edit it; this machine and one with the
 * Meatspace client show theirs. How a host is reached can be changed, with its spaces kept.
 */
export function HostDialog({ host, onDelete, onClose }: Props) {
  /** The host's connection is being changed. */
  const [changing, setChanging] = useState(false);
  /** The host as it was just saved. */
  const [saved, setSaved] = useState<HostInfo>();
  const shown = saved ?? host;
  const onSaved = (h: HostInfo) => {
    // One reached by a command is done; one with a client may still need it installed.
    if (!h.client) return onClose();
    // The folders it had are what its client is offered.
    setSaved({ ...h, roots: h.roots.length ? h.roots : (shown?.roots ?? []) });
    setChanging(false);
  };
  const change = (now: HostInfo) => {
    setSaved(now);
    setChanging(true);
  };
  if (!shown || changing)
    return <ConnectHost host={shown} onSaved={onSaved} onClose={shown ? () => setChanging(false) : onClose} />;
  if (shown.client)
    return <MachineDialog host={shown} onChangeWay={change} onDelete={() => onDelete(shown)} onClose={onClose} />;
  if (shown.name === LOCAL_HOST)
    return (
      <Dialog title={shown.name} onClose={onClose}>
        <fieldset className="ms-field ms-host-roots">
          <legend>{FOLDERS}</legend>
          {shown.roots.map((r) => (
            <div key={r}>
              <Icon name="dir" />
              <code>{r}</code>
            </div>
          ))}
        </fieldset>
        <CheckPanel host={shown} />
      </Dialog>
    );
  return <EditHost host={shown} onChangeWay={change} onDelete={onDelete} onClose={onClose} />;
}

const WAYS = [
  { value: "client", label: "Meatspace client" },
  { value: "command", label: "No client (only Claude, no Sites)" },
];

type ConnectProps = { host?: HostInfo | undefined; onSaved: (host: HostInfo) => void; onClose: () => void };

/** How a new host, or `host` from now on, is reached. */
function ConnectHost({ host, onSaved, onClose }: ConnectProps) {
  // One without the client is changed in its own dialog, unless it's to have one.
  const [way, setWay] = useState("client");
  const [name, setName] = useState(host?.name ?? "");
  const [draft, setDraft] = useState(() => (host ? toHostDraft(host) : newHostDraft));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const settings = way === "client" ? clientSettings(draft) : fromHostDraft(draft);
  const badName = !!name && !HostId.safeParse(name).success;
  const save = async () => {
    if (!settings) return;
    setSaving(true);
    setError(undefined);
    try {
      onSaved(await saveHost(name, settings, !host));
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={host ? `Connection to ${host.name}` : "Add host"}
      primary={saving ? "Saving…" : host ? "Save" : "Add"}
      primaryDisabled={saving || !name || badName || !settings}
      onPrimary={() => void save()}
      onClose={onClose}
    >
      <RadioOptions label="On that machine" options={WAYS} value={way} onChange={setWay} />
      {!host && <HostName value={name} onChange={setName} />}
      {way === "client" ? (
        <>
          <PrefixField label={`Command to reach ${name || "it"}`} draft={draft} onChange={setDraft} />
          <p className="ms-dialog-text">
            Meatspace connects with this and can't answer questions. For SSH, use a key, and connect once by hand first.
          </p>
        </>
      ) : (
        <HostFields draft={draft} onChange={setDraft} />
      )}
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}

/** A new host's name, always lower case, as phones start a field with a capital. */
function HostName({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  return (
    <TextField
      label="Name"
      required
      autoCapitalize="none"
      spellCheck={false}
      invalid={!!value && !HostId.safeParse(value).success}
      value={value}
      onChange={(e) => onChange(e.target.value.trim().toLowerCase())}
    />
  );
}

type FieldProps = { label: string; draft: HostDraft; onChange: (d: HostDraft) => void };

/** The prefix, all that a host with the client needs. */
const PrefixField = ({ label, draft, onChange }: FieldProps) => (
  <TextArea
    label={label}
    mono
    required
    autoCapitalize="none"
    spellCheck={false}
    placeholder="ssh myhost"
    aria-invalid={!splitWords(draft.prefix) || undefined}
    className="ms-lines"
    value={draft.prefix}
    onChange={(e) => onChange(withPrefix(draft, e.target.value))}
  />
);

type EditProps = Required<Props> & {
  /** Given the host as it's edited. */
  onChangeWay: (host: HostInfo) => void;
};

function EditHost({ host, onChangeWay, onDelete, onClose }: EditProps) {
  const { file, draft, setDraft, loadError, state, reload, flush } = useAutosavedFile({
    load: () => getHost(host.name),
    // Only a valid draft is saved.
    save: (d: HostDraft) => saveHost(host.name, fromHostDraft(d) as HostSettings),
    toDraft: toHostDraft,
    valid: (d) => !!fromHostDraft(d),
  });
  // Saved first, so the list behind shows the edit.
  const close = () => void flush().finally(onClose);
  const remove = () => void flush().finally(() => onDelete(file ?? host));
  return (
    <Dialog
      title={host.name}
      onClose={close}
      footer={
        <>
          <DeleteButton onClick={remove} />
          <button
            type="button"
            onClick={() =>
              void flush().finally(() => onChangeWay({ ...(file ?? host), ...(draft && fromHostDraft(draft)) }))
            }
          >
            Change connection
          </button>
          {draft && <SaveStatus state={state} />}
        </>
      }
    >
      {loadError ? (
        <ErrorState message={loadError} onRetry={reload} />
      ) : !draft || !file ? (
        <LoadingState />
      ) : (
        <>
          <HostFields draft={draft} onChange={setDraft} />
          <CheckPanel host={file} beforeCheck={flush} />
        </>
      )}
    </Dialog>
  );
}

/** The prefix, then the agent command, which follows the prefix until it's edited, then the roots. */
function HostFields({ draft, onChange }: { draft: HostDraft; onChange: (d: HostDraft) => void }) {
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
