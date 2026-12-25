import { HostId, type HostInfo, type MachineInfo, type PairingCode } from "@meatspace/shared";
import { Fragment, type ReactNode, useState } from "react";
import { errorText } from "../api";
import { modeName } from "../roles";
import { DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { Switch, TextArea, TextField } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { CodeBlock } from "../ui/Markdown";
import { Row } from "../ui/Row";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { StatusMark } from "../ui/StatusMark";
import { clock, when } from "../ui/time";
import { CheckPanel } from "./CheckPanel";
import { FOLDERS, lines, useHosts } from "./hosts";
import { clientAddress, installCommand, newCode, useMachines } from "./machines";

/** Text to copy to the other machine: a label over it, and a button that copies it. */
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

type AddProps = {
  name: string;
  /** Given for a new machine, whose name can be typed; otherwise it's an SSH host moving over, or a machine paired again. */
  onName?: (name: string) => void;
  /** Its folders so far. */
  roots?: readonly string[];
  /** Above the fields, e.g. the choice of how to reach the machine. */
  children?: ReactNode;
  onClose: () => void;
};

/** Connects a machine through the Meatspace client: what it's called and may do, then the command and the code for it. */
export function AddMachine({ name, onName, roots = [], children, onClose }: AddProps) {
  const { value: machines, error: listError } = useMachines();
  const { list: hosts, error: hostsError } = useHosts();
  const machine = machines?.find((m) => m.name === name);
  const [address, setAddress] = useState(() =>
    // This browser's own localhost is another machine's too, so it's no address to suggest.
    window.location.protocol === "https:" ? window.location.origin : "",
  );
  const [addressLeft, setAddressLeft] = useState(false);
  const [folders, setFolders] = useState(roots.join("\n"));
  const [chosen, setTerminals] = useState<boolean>();
  const terminalsWereOff = !onName && machine?.terminals === false;
  const terminals = chosen ?? !terminalsWereOff;
  const [code, setCode] = useState<PairingCode>();
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<string>();
  /** When the machine was last paired before the code was made. */
  const [before, setBefore] = useState<string>();
  const badName = !!name && !HostId.safeParse(name).success;
  // Its code would take the name over from the machine that has it.
  const taken = !!onName && !code && !!hosts?.some((h) => h.name === name);
  const server = clientAddress(address);
  const problem = error ?? listError ?? hostsError;

  const make = async () => {
    setMaking(true);
    setError(undefined);
    try {
      const made = await newCode(name);
      setBefore(machine?.pairedAt);
      setCode(made);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setMaking(false);
    }
  };

  if (code && server) {
    const paired = machine?.pairedAt !== before ? machine : undefined;
    const expired = !paired && Date.now() > Date.parse(code.expiresAt);
    return (
      <Dialog
        title={`Connect ${name}`}
        onClose={onClose}
        footer={
          !paired && (
            <button type="button" onClick={() => setCode(undefined)}>
              Back
            </button>
          )
        }
      >
        {paired?.connected ? (
          <CheckPanel host={{ name, roots: paired.folders ?? [], client: true, connected: true }} />
        ) : (
          <>
            {!expired && (
              <>
                <ToCopy
                  label={`1. Run this on ${name}, as your normal user, not root`}
                  text={installCommand(server, { folders: lines(folders), terminals, terminalsWereOff })}
                />
                <ToCopy label="2. Paste this code when it asks. Installing then takes a few minutes" text={code.code} />
              </>
            )}
            <Waiting paired={!!paired} code={code} expired={expired} making={making} onNewCode={() => void make()} />
          </>
        )}
        {problem && <ErrorState message={problem} />}
      </Dialog>
    );
  }
  return (
    <Dialog
      title={onName ? "Add host" : `Connect ${name}`}
      primary={making ? "Making the code…" : "Next"}
      primaryDisabled={making || !name || badName || taken || !server || !machines || !hosts}
      onPrimary={() => void make()}
      onClose={onClose}
    >
      {children}
      {onName && (
        <HostName
          value={name}
          onChange={onName}
          error={taken ? `There's already a host ${name}. Open it to connect it again.` : undefined}
        />
      )}
      <TextField
        label={`Meatspace address, as ${name || "that machine"} reaches it`}
        required
        inputMode="url"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="https://"
        value={address}
        error={addressLeft && address && !server ? "Enter an https:// address" : undefined}
        onBlur={() => setAddressLeft(true)}
        onChange={(e) => setAddress(e.target.value)}
      />
      <TextArea
        label={`${FOLDERS}, one per line`}
        mono
        autoCapitalize="none"
        spellCheck={false}
        className="ms-lines"
        placeholder="~/meatspace"
        value={folders}
        onChange={(e) => setFolders(e.target.value)}
      />
      <Switch label="Allow terminals" checked={terminals} onChange={setTerminals} />
      {problem && <ErrorState message={problem} />}
    </Dialog>
  );
}

/** A new host's name, always lower case, as phones start a field with a capital. */
export function HostName({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (name: string) => void;
  error?: string | undefined;
}) {
  return (
    <TextField
      label="Name"
      required
      autoCapitalize="none"
      spellCheck={false}
      invalid={!!value && !HostId.safeParse(value).success}
      {...(error && { error })}
      value={value}
      onChange={(e) => onChange(e.target.value.trim().toLowerCase())}
    />
  );
}

/** Whether the machine has paired yet with `code`, and a new code once that one is too old. */
function Waiting({
  paired,
  code,
  expired,
  making,
  onNewCode,
}: {
  paired: boolean;
  code: PairingCode;
  expired: boolean;
  making: boolean;
  onNewCode: () => void;
}) {
  const text = paired
    ? "Paired. Connecting…"
    : expired
      ? "The code expired"
      : `Waiting. The code expires at ${clock(new Date(code.expiresAt))}`;
  return (
    <div role="status">
      <Row
        icons={<StatusMark tone={expired ? "bad" : "unknown"} label={text} />}
        actions={
          expired && (
            <button type="button" disabled={making} onClick={onNewCode}>
              New code
            </button>
          )
        }
      >
        {text}
      </Row>
    </div>
  );
}

/** A machine that runs the Meatspace client: how it's doing, and what's set on the machine itself. */
export function MachineDialog({
  host,
  onConnect,
  onDelete,
  onClose,
}: {
  host: HostInfo;
  /** Pairs it again, e.g. after it was set up anew. */
  onConnect: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const { value: machines, error, refresh } = useMachines();
  const machine = machines?.find((m) => m.name === host.name);
  return (
    <Dialog
      title={host.name}
      onClose={onClose}
      footer={
        machine && (
          <>
            <DeleteButton onClick={onDelete} />
            <button type="button" onClick={onConnect}>
              {machine.paired ? "Pair again" : "Connect"}
            </button>
          </>
        )
      }
    >
      {error && <ErrorState message={error} onRetry={refresh} />}
      {machine ? <MachineFacts host={host} machine={machine} /> : !error && <LoadingState />}
    </Dialog>
  );
}

/** What to do about the machine's client, over the command that does it. */
function updateLabel({ name, needsUpdate, autoUpdate }: MachineInfo) {
  if (needsUpdate)
    return autoUpdate
      ? `Spaces on ${name} are offline until it updates itself. To do it now, run this there`
      : `Spaces on ${name} are offline until you update it. Run this there`;
  return autoUpdate
    ? `Update available. ${name} installs it when nothing runs there. To do it now, run this there. Running agents stop, and go on when next used`
    : `Update available. Run this on ${name}. Agents running there stop, and go on when next used`;
}

function MachineFacts({ host, machine }: { host: HostInfo; machine: MachineInfo }) {
  const { name, paired, connected, needsUpdate, updateAvailable, lastSeen, folders = [] } = machine;
  const { terminals, loosestMode, autoUpdate } = machine;
  if (!paired)
    return (
      <p className="ms-dialog-text">The client was removed. Spaces on {name} are offline until you connect it again.</p>
    );
  // Only what's known now: the host was read when the dialog opened.
  const { error: _, ...known } = host;
  const lately = lastSeen ? `Last connected ${when(lastSeen)}` : "It hasn't connected yet";
  const offline = { error: needsUpdate ? `Its client is too old. ${lately}` : lately };
  // As the machine last said; nothing until it has.
  const facts = [
    terminals !== undefined && ["Terminals", terminals ? "On" : "Off"],
    loosestMode && ["Loosest permission mode", modeName(loosestMode)],
    autoUpdate !== undefined && [
      "Updates",
      autoUpdate ? "By itself, when nothing runs there" : "Only when you run the update",
    ],
  ].filter((fact) => fact !== false && fact !== undefined);
  return (
    <>
      <CheckPanel host={{ ...known, connected, ...(!connected && offline) }} />
      {(needsUpdate || updateAvailable) && (
        <ToCopy label={updateLabel(machine)} text="~/.local/bin/meatspace-client update" />
      )}
      {folders.length > 0 && (
        <fieldset className="ms-field ms-host-roots">
          <legend>{FOLDERS}</legend>
          {folders.map((f) => (
            <div key={f}>
              <Icon name="dir" />
              <code>{f}</code>
            </div>
          ))}
        </fieldset>
      )}
      {facts.length > 0 && (
        <>
          <dl className="ms-facts">
            {facts.map(([label, value]) => (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </Fragment>
            ))}
          </dl>
          <p className="ms-dialog-text">
            {!connected && "As of when it last connected. "}To change these or the folders, run{" "}
            <code>~/.local/bin/meatspace-client</code> on {name}. It lists the commands.
          </p>
        </>
      )}
    </>
  );
}
