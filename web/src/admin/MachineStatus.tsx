import type { HostInfo, MachineInfo } from "@meatspace/shared";
import { Fragment, type ReactNode, useState } from "react";
import { meatspaceHost } from "../meatspaceHost";
import { modeName } from "../roles";
import { Switch, TextArea, TextField } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { InfoCard } from "../ui/InfoCard";
import { CodeBlock } from "../ui/Markdown";
import { when } from "../ui/time";
import { CheckPanel, type Status } from "./CheckPanel";
import { clientSettings, FOLDERS, type HostDraft, lines } from "./hosts";
import { installCommand } from "./machines";
import { splitWords } from "./shellWords";

/** A command to copy: a label over it, and a button that copies it. */
export function ToCopy({ label, text }: { label: string; text: string }) {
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

/** How the machine is doing, in a few words and a mark. What a new one still needs isn't a failure. */
function statusOf({ connected, asleep, error, needs, folders }: MachineInfo): Status {
  if (asleep) return { text: "Asleep", tone: "unknown" };
  if (connected) return { text: "Connected", tone: "ok" };
  if (!error) return { text: "Connecting…", tone: "unknown" };
  if (needs === "update") return { text: "Needs an update", tone: "bad" };
  if (needs === "install" && !folders) return { text: "Client not installed yet", tone: "unknown" };
  return { text: folders ? "Not connected" : "Can't connect", tone: "bad" };
}

/** The client's own command, as typed on the machine: it may not be on the PATH there. */
export const CLIENT = "~/.local/bin/meatspace-client";

type FactsProps = {
  host: HostInfo;
  machine: MachineInfo;
  installer: string;
  beforeCheck: () => Promise<void>;
  /** What its agents may do: after what needs doing, before what's set on the machine. */
  level: ReactNode;
  /** What's set here rather than on the machine; it shows once the client is there. */
  children: ReactNode;
};

/**
 * A machine that runs the Meatspace client: how it's doing, how the client gets there, and what's set on the machine
 * itself.
 */
export function MachineStatus({ host, machine, installer, beforeCheck, level, children }: FactsProps) {
  const { name, connected, error, needs, updateAvailable, lastSeen, folders, terminals, loosestMode } = machine;
  // Only what's known now: the host was read when the dialog opened.
  const { error: _, ...known } = host;
  const prefix = host.prefix ?? [];
  const status = statusOf(machine);
  // What the status says already, and what comes next is right below it.
  const said = needs === "update" || status.tone === "unknown";
  // One from before it could be: its owner was never asked.
  const asks = machine.claudeAccounts === undefined;
  const install = !connected && (needs === "install" || (!folders && !!error && needs === undefined));
  // As the machine last said; nothing until it has.
  const facts = [
    !connected && lastSeen && ["Last connected", when(lastSeen)],
    terminals !== undefined && ["Terminals", terminals ? "On" : "Off"],
    loosestMode && ["Loosest permission mode", modeName(loosestMode)],
  ].filter((fact) => !!fact);
  return (
    <>
      <CheckPanel
        host={{ ...known, connected, ...(error && !said && { error }) }}
        status={status}
        beforeCheck={beforeCheck}
      />
      {needs === "forget" && (
        <ToCopy label={`To use it with this Meatspace, run on ${name}`} text={`${CLIENT} forget`} />
      )}
      {install && <Install prefix={prefix} installer={installer} folders={folders ?? host.roots} />}
      {(needs === "update" || (connected && updateAvailable)) && (
        <div className="ms-update">
          <h3>{needs === "update" ? "Update needed" : "Update available"}</h3>
          <p className="ms-dialog-text">
            {needs === "update" && "Its spaces are offline until then. "}
            Agents on {name} stop for the update, and go on when next used.
          </p>
          <ToCopy
            label={`Update command. ${runHere()}`}
            text={installCommand(prefix, installer, { claudeAccounts: asks })}
          />
          {asks && <p className="ms-dialog-text">{SETS_ACCOUNT}</p>}
        </div>
      )}
      {level}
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

type MaySleepProps = { draft: HostDraft; onChange: (d: HostDraft) => void; failed: MachineInfo["commandFailed"] };

/** For a machine that suspends while nothing is connected to it. */
export const MaySleep = ({ draft, onChange, failed }: MaySleepProps) => (
  <>
    <div className="ms-field-label">
      <Switch label="It can sleep" checked={draft.maySleep} onChange={(maySleep) => onChange({ ...draft, maySleep })} />
      <InfoCard label="It can sleep">
        Disconnected when there's no work there, reconnected when there is. Meanwhile timers there don't fire and
        messages from its Sites wait. The wake command runs before connecting, only needed if connecting doesn't wake
        it; the sleep command runs after disconnecting.
      </InfoCard>
    </div>
    {draft.maySleep && (
      <>
        <CommandLine
          label={`Wake command on ${meatspaceHost()} (optional)`}
          value={draft.wakeCommand}
          failed={failed?.wake}
          onSet={(wakeCommand) => onChange({ ...draft, wakeCommand })}
        />
        <CommandLine
          label={`Sleep command on ${meatspaceHost()} (optional)`}
          value={draft.sleepCommand}
          failed={failed?.sleep}
          onSet={(sleepCommand) => onChange({ ...draft, sleepCommand })}
        />
      </>
    )}
  </>
);

type CommandLineProps = { label: string; value: string; failed?: string | undefined; onSet: (value: string) => void };

/** A command Meatspace runs by itself: set on leaving the field, so that a half-typed one is never run. */
function CommandLine({ label, value, failed, onSet }: CommandLineProps) {
  const [typed, setTyped] = useState<string>();
  const shown = typed ?? value;
  return (
    <TextField
      label={label}
      autoCapitalize="none"
      spellCheck={false}
      invalid={!splitWords(shown)}
      {...(failed && { error: `It failed: ${failed}` })}
      value={shown}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={() => {
        if (typed !== undefined) onSet(typed);
        setTyped(undefined);
      }}
    />
  );
}

type SitesAddressProps = { name: string; draft: HostDraft; onChange: (d: HostDraft) => void };

/** Where the browser finds the Sites of the spaces there. */
export const SitesAddress = ({ name, draft, onChange }: SitesAddressProps) => (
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
const runHere = () => `Run it on ${meatspaceHost()}, the machine Meatspace runs on, as the same account`;

/** What `--claude-accounts` in the command allows. */
const SETS_ACCOUNT = (
  <>
    <code>--claude-accounts</code> puts Claude there on Meatspace's account, also in sessions you start yourself. Leave
    it out to keep its own login.
  </>
);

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
        label={`Install command. ${runHere()}. Takes a few minutes`}
        text={installCommand(prefix, installer, { folders: lines(folders), claudeAccounts: true })}
      />
      <p className="ms-dialog-text">{SETS_ACCOUNT}</p>
    </>
  );
}
