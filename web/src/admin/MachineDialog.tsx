import type { HostInfo, HostSettings, MachineInfo } from "@meatspace/shared";
import { Fragment, type ReactNode, useState } from "react";
import { modeName } from "../roles";
import { useAutosavedFile } from "../ui/autosave";
import { DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { TextArea, TextField } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { CodeBlock } from "../ui/Markdown";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { when } from "../ui/time";
import { CheckPanel, type Status } from "./CheckPanel";
import { clientSettings, FOLDERS, getHost, type HostDraft, lines, saveHost, toHostDraft } from "./hosts";
import { installCommand, useMachines } from "./machines";

/** A command to copy: a label over it, and a button that copies it. */
function ToCopy({ label, text }: { label: string; text: string }) {
  return (
    <div className="ms-field">
      <span className="ms-copy-label">{label}</span>
      <div className="ms-md ms-copy">
        <CodeBlock>
          <code>{text}</code>
        </CodeBlock>
      </div>
    </div>
  );
}

type Props = {
  host: HostInfo;
  /** Changes how it's reached; given the host with the folders its machine allows. */
  onChangeWay: (host: HostInfo) => void;
  onDelete: () => void;
  onClose: () => void;
};

/**
 * A machine that runs the Meatspace client: how it's doing, how the client gets there, where its Sites are, and what's
 * set on the machine itself.
 */
export function MachineDialog({ host, onChangeWay, onDelete, onClose }: Props) {
  const { value, error, refresh } = useMachines();
  const machine = value?.machines.find((m) => m.name === host.name);
  const { file, loadError, draft, setDraft, state, reload, flush } = useAutosavedFile({
    load: () => getHost(host.name),
    // Only a valid draft is saved.
    save: (d: HostDraft) => saveHost(host.name, clientSettings(d) as HostSettings),
    toDraft: toHostDraft,
    valid: (d) => !!clientSettings(d),
  });
  // Saved first, so what shows next has the edit.
  const change = () =>
    void flush().finally(() =>
      onChangeWay({
        ...(file ?? host),
        ...(draft && clientSettings(draft)),
        roots: machine?.folders ?? host.roots,
      }),
    );
  return (
    <Dialog
      title={host.name}
      onClose={() => void flush().finally(onClose)}
      footer={
        <>
          <DeleteButton onClick={() => void flush().finally(onDelete)} />
          <button type="button" onClick={change}>
            Change connection
          </button>
          {draft && <SaveStatus state={state} />}
        </>
      }
    >
      {error && <ErrorState message={error} onRetry={refresh} />}
      {value && machine ? (
        <MachineFacts host={host} machine={machine} installer={value.installer}>
          {loadError && <ErrorState message={loadError} onRetry={reload} />}
          {draft && <SitesAddress name={host.name} draft={draft} onChange={setDraft} />}
        </MachineFacts>
      ) : (
        !error && <LoadingState />
      )}
    </Dialog>
  );
}

/** How the machine is doing, in a few words and a mark. What a new one still needs isn't a failure. */
function statusOf({ name, connected, error, needs, folders }: MachineInfo): Status {
  if (connected) return { text: "Connected", tone: "ok" };
  if (!error) return { text: "Connecting…", tone: "unknown" };
  if (needs === "update") return { text: "Needs an update", tone: "bad" };
  if (needs === "install" && !folders) return { text: "Waiting for the client to be installed", tone: "unknown" };
  return { text: folders ? "Not connected" : `Can't connect to ${name}`, tone: "bad" };
}

/** The client's own command, as typed on the machine: it may not be on the PATH there. */
const CLIENT = "~/.local/bin/meatspace-client";

type FactsProps = { host: HostInfo; machine: MachineInfo; installer: string; children: ReactNode };

/** `children` is what's set here rather than on the machine; it shows once the client is there. */
function MachineFacts({ host, machine, installer, children }: FactsProps) {
  const { name, connected, error, needs, updateAvailable, lastSeen, folders, terminals, loosestMode } = machine;
  // Only what's known now: the host was read when the dialog opened.
  const { error: _, ...known } = host;
  const prefix = host.prefix ?? [];
  const status = statusOf(machine);
  // What the status says already, and what comes next is right below it.
  const said = needs === "update" || status.tone === "unknown";
  const install = !connected && (needs === "install" || (!folders && !!error && needs === undefined));
  // As the machine last said; nothing until it has.
  const facts = [
    !connected && lastSeen && ["Last connected", when(lastSeen)],
    terminals !== undefined && ["Terminals", terminals ? "On" : "Off"],
    loosestMode && ["Loosest permission mode", modeName(loosestMode)],
  ].filter((fact) => !!fact);
  return (
    <>
      <CheckPanel host={{ ...known, connected, ...(error && !said && { error }) }} status={status} />
      {needs === "forget" && (
        <ToCopy label={`To use it with this Meatspace, run on ${name}`} text={`${CLIENT} forget`} />
      )}
      {install && <Install prefix={prefix} installer={installer} folders={folders ?? host.roots} />}
      {(needs === "update" || (connected && updateAvailable)) && (
        <>
          <p className="ms-dialog-text">
            {needs === "update"
              ? `Spaces on ${name} are offline until its client is updated.`
              : "An update of its client is available."}{" "}
            Agents there stop for it, and go on when next used.
          </p>
          <ToCopy label={RUN_HERE} text={installCommand(prefix, installer)} />
        </>
      )}
      {!install && folders && (
        <>
          <fieldset className="ms-field ms-host-roots">
            <legend>{FOLDERS}</legend>
            {folders.map((f) => (
              <div key={f}>
                <Icon name="dir" />
                <code>{f}</code>
              </div>
            ))}
          </fieldset>
          <dl className="ms-facts">
            {facts.map(([label, value]) => (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </Fragment>
            ))}
          </dl>
          <ToCopy label={`To change these, run on ${name}`} text={CLIENT} />
          {children}
        </>
      )}
    </>
  );
}

type SitesAddressProps = { name: string; draft: HostDraft; onChange: (d: HostDraft) => void };

/** Where the browser finds the Sites of the spaces there. */
const SitesAddress = ({ name, draft, onChange }: SitesAddressProps) => (
  <>
    <TextField
      label="Address of its Sites"
      type="url"
      inputMode="url"
      autoCapitalize="none"
      spellCheck={false}
      placeholder="https://sites.example.com"
      invalid={!clientSettings(draft)}
      value={draft.sitesAddress}
      onChange={(e) => onChange({ ...draft, sitesAddress: e.target.value })}
    />
    <p className="ms-dialog-text">
      Where your browser opens the Sites of spaces on {name}: https, without a path. Only needed if they have Sites. A
      reverse proxy there has to forward it to the client, at <code>127.0.0.1:8466</code> unless you changed that. See
      “Sites on the machine” in <code>docs/INSTALL.md</code>.
    </p>
  </>
);

/** Where the installer's command is run: it uses the SSH key and known machines that Meatspace connects with. */
const RUN_HERE = "Run on the machine Meatspace runs on (local), as the same account";

type InstallProps = { prefix: readonly string[]; installer: string; folders: readonly string[] };

/** The command that puts the client on a machine, with the folders its spaces may use, `folders` at first. */
function Install({ prefix, installer, folders: before }: InstallProps) {
  const [folders, setFolders] = useState(before.join("\n"));
  return (
    <>
      <TextArea
        label={`${FOLDERS}, one per line. They have to exist`}
        mono
        autoCapitalize="none"
        spellCheck={false}
        className="ms-lines"
        placeholder="~/meatspace, made if this is empty"
        value={folders}
        onChange={(e) => setFolders(e.target.value)}
      />
      <ToCopy
        label={`To install the client: ${RUN_HERE[0]?.toLowerCase()}${RUN_HERE.slice(1)}. Takes a few minutes`}
        text={installCommand(prefix, installer, lines(folders))}
      />
    </>
  );
}
