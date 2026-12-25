import { HostId, type HostInfo, type HostSettings, LOCAL_HOST } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { errorText } from "../api";
import { useAutosavedFile } from "../ui/autosave";
import { DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { RadioOptions, TextArea } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { CheckPanel } from "./CheckPanel";
import {
  FOLDERS,
  fromHostDraft,
  getHost,
  type HostDraft,
  lines,
  newHostDraft,
  saveHost,
  toHostDraft,
  withPrefix,
} from "./hosts";
import { AddMachine, HostName, MachineDialog } from "./MachineDialog";
import { splitWords } from "./shellWords";

type Props = {
  /** The host to show, or none for Add host. */
  host?: HostInfo;
  onDelete: (host: HostInfo) => void;
  onClose: () => void;
};

/**
 * A host's dialog: Add host connects or creates one; one reached by a command saves as you edit it; this machine and one
 * with the Meatspace client show theirs.
 */
export function HostDialog({ host, onDelete, onClose }: Props) {
  // An SSH host moving over to the client, or a machine being paired again: its folders so far.
  const [connecting, setConnecting] = useState<readonly string[]>();
  if (!host) return <NewHost onClose={onClose} />;
  if (connecting) return <AddMachine name={host.name} roots={connecting} onClose={onClose} />;
  if (host.client)
    return (
      <MachineDialog
        host={host}
        onConnect={() => setConnecting(host.roots)}
        onDelete={() => onDelete(host)}
        onClose={onClose}
      />
    );
  if (host.name === LOCAL_HOST)
    return (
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
  return <EditHost host={host} onConnect={setConnecting} onDelete={onDelete} onClose={onClose} />;
}

const WAYS = [
  { value: "client", label: "Meatspace client" },
  { value: "command", label: "SSH or another command" },
];

function NewHost({ onClose }: { onClose: () => void }) {
  const [way, setWay] = useState("client");
  const [name, setName] = useState("");
  const ways = <RadioOptions label="Connected by" options={WAYS} value={way} onChange={setWay} />;
  return way === "client" ? (
    <AddMachine name={name} onName={setName} onClose={onClose}>
      {ways}
    </AddMachine>
  ) : (
    <NewCommandHost name={name} onName={setName} onClose={onClose}>
      {ways}
    </NewCommandHost>
  );
}

type NewProps = { name: string; onName: (name: string) => void; children: ReactNode; onClose: () => void };

function NewCommandHost({ name, onName, children, onClose }: NewProps) {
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
      {children}
      <HostName value={name} onChange={onName} />
      <HostFields draft={draft} onChange={setDraft} />
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}

function EditHost({ host, onConnect, onDelete, onClose }: Required<Props> & { onConnect: (roots: string[]) => void }) {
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
            onClick={() => void flush().finally(() => onConnect(draft ? lines(draft.roots) : host.roots))}
          >
            Move to client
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
      {field("roots", `${FOLDERS}, one per line`, true)}
    </>
  );
}
