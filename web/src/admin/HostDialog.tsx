import { type HostCheck, HostId, type HostInfo, type HostSettings, LOCAL_HOST } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { useAutosavedFile } from "../ui/autosave";
import { DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { TextArea, TextField } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { CliRow } from "./CliRow";
import { HostStatus, hostStatusText } from "./HostStatus";
import {
  checkHost,
  fromHostDraft,
  getHost,
  type HostDraft,
  newHostDraft,
  saveHost,
  toHostDraft,
  withPrefix,
} from "./hosts";
import { splitWords } from "./shellWords";

type Props = {
  /** The host to show, or none for Add host. */
  host?: HostInfo;
  onDelete: (host: HostInfo) => void;
  onClose: () => void;
};

/** A host's dialog: Add host creates one; another host saves as you edit it; this machine shows its folders. */
export function HostDialog({ host, onDelete, onClose }: Props) {
  if (!host) return <NewHost onClose={onClose} />;
  if (host.name === LOCAL_HOST)
    return (
      <Dialog title={host.name} onClose={onClose}>
        <fieldset className="ms-field ms-host-roots">
          <legend>Roots</legend>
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
  return <EditHost host={host} onDelete={onDelete} onClose={onClose} />;
}

function NewHost({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [draft, setDraft] = useState(newHostDraft);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();
  const settings = fromHostDraft(draft);
  const badName = !!name && !HostId.safeParse(name).success;
  const create = async () => {
    if (!settings) return;
    setCreating(true);
    setError(undefined);
    try {
      await saveHost(name, settings, true);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setCreating(false);
    }
  };
  return (
    <Dialog
      title="Add host"
      primary={creating ? "Adding…" : "Add"}
      primaryDisabled={creating || !name || badName || !settings}
      onPrimary={() => void create()}
      onClose={onClose}
    >
      <TextField
        label="Name"
        required
        invalid={badName}
        value={name}
        onChange={(e) => setName(e.target.value.trim())}
      />
      <HostFields draft={draft} onChange={setDraft} />
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}

function EditHost({ host, onDelete, onClose }: Required<Props>) {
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
  const field = (key: keyof HostDraft, label: string, required = false) => (
    <TextArea
      label={label}
      mono
      required={required}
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
      {field("roots", "Roots", true)}
    </>
  );
}

/**
 * The host's status, with Check: it starts the host's agent if it isn't running and finds its
 * agent CLIs, which it lists once it has run.
 */
function CheckPanel({ host, beforeCheck }: { host: HostInfo; beforeCheck?: () => Promise<void> }) {
  const [checked, setChecked] = useState<HostCheck>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const shown = checked?.host ?? host;
  const check = async () => {
    setChecking(true);
    setError(undefined);
    try {
      await beforeCheck?.();
      setChecked(await checkHost(host.name));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="ms-host-check">
      <Row
        icons={<HostStatus host={shown} />}
        actions={
          <button type="button" disabled={checking} onClick={() => void check()}>
            {checking ? "Checking…" : "Check"}
          </button>
        }
      >
        {hostStatusText(shown)}
      </Row>
      {shown.error && <ErrorState message={shown.error} />}
      {checked?.clis.map((cli) => (
        <CliRow key={cli.id} cli={cli} />
      ))}
      {checked?.clisError && <ErrorState message={checked.clisError} />}
      {error && <ErrorState message={error} />}
    </div>
  );
}
