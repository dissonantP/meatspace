import { CLIENT_COMMAND as CLIENT, ClientHostSettings, type HostInfo, type MachineInfo } from "@meatspace/shared";
import { Fragment, type ReactNode, useState } from "react";
import { errorText } from "../api";
import { meatspaceHost } from "../meatspaceHost";
import { useMachineNeeds } from "../overview/overview";
import { modeName } from "../roles";
import { Switch, TextArea, TextField } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { InfoCard } from "../ui/InfoCard";
import { CodeBlock } from "../ui/Markdown";
import { StateIndicator } from "../ui/State";
import { ErrorState } from "../ui/StatePatterns";
import { StatusMark } from "../ui/StatusMark";
import { when } from "../ui/time";
import { CheckPanel, type Status } from "./CheckPanel";
import { FOLDERS, type HostDraft, lines, SLEEP_HINT, WAKE_HINT } from "./hosts";
import { installCommand, startUpdate } from "./machines";
import { quoteProblem } from "./shellWords";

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
  const { name, connected, error, needs, updateAvailable, lastSeen, folders, terminals, loosestMode, meatspace } =
    machine;
  // Only what's known now: the host was read when the dialog opened.
  const { error: _, ...known } = host;
  const prefix = host.prefix ?? [];
  const updating = machine.update?.state === "running";
  // The client restarts in the middle of it, which is no failure.
  const short = useMachineNeeds(name).short;
  const basic = statusOf(machine);
  // Connected isn't all there is to say while something there needs the user.
  const status: Status = updating
    ? { text: "Updating…", tone: "unknown" }
    : short && connected
      ? { text: `Connected · ${short}`, tone: "bad" }
      : basic;
  // What the status says already, and what comes next is right below it.
  const said = needs === "update" || status.tone === "unknown";
  const install = !updating && !connected && (needs === "install" || (!folders && !!error && needs === undefined));
  // As the machine last said; nothing until it has.
  const facts = [
    !connected && lastSeen && ["Last connected", when(lastSeen)],
    terminals !== undefined && ["Terminals", terminals ? "On" : "Off"],
    loosestMode && ["Loosest permission mode", modeName(loosestMode)],
    meatspace && ["Its Meatspace", meatspace === "reachable" ? "Reachable" : "Can't be reached"],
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
      {(needs === "update" || (connected && updateAvailable) || machine.update) && (
        <Update prefix={prefix} installer={installer} machine={machine} />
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

type UpdateProps = { prefix: readonly string[]; installer: string; machine: MachineInfo };

/**
 * A newer client for the machine: a button that has Meatspace run the installer there, how that goes, and the command to
 * run by hand, for when Meatspace can't (SSH that asks for a passphrase or password).
 */
function Update({ prefix, installer, machine }: UpdateProps) {
  const { name, connected, needs, updateAvailable, update, working } = machine;
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string>();
  /** Whether it ran while this dialog was open: only then is its end news. */
  const [watched, setWatched] = useState(false);
  if (update?.state === "running" && !watched) setWatched(true);
  // A second click before that was seen was refused, which is nothing to keep showing.
  if (update?.state === "running" && error) setError(undefined);
  // One from before it could be: its owner was never asked.
  const asks = machine.claudeAccounts === undefined && !machine.meatspace;
  const offered = needs === "update" || (connected && updateAvailable);
  const running = update?.state === "running";
  const start = async () => {
    setAsking(true);
    setError(undefined);
    try {
      await startUpdate(name);
      setWatched(true);
    } catch (e) {
      setError(errorText(e));
    }
    setAsking(false);
  };
  const ran = update?.state === "ran";
  if (ran && connected && !offered)
    return watched ? (
      <div className="ms-update">
        <p className="ms-update-done" role="status">
          <StatusMark tone="ok" label="Updated" />
          Updated: {name} is back on the new version.
        </p>
      </div>
    ) : null;
  // A failed one may have got far enough that there's nothing left to run.
  if (!offered && !update) return null;
  // Not again while it runs, or before the machine is back from it.
  const open = offered && !running && !ran;
  const title = needs === "update" ? "Update needed" : "Update available";
  return (
    <div className="ms-update">
      <h3>{running ? "Updating" : offered ? title : "Update"}</h3>
      {open && (
        <p className="ms-dialog-text">
          {needs === "update" && "Its spaces are offline until then. "}
          Agents on {name} stop for the update, and go on when next used.
        </p>
      )}
      {open && asks && <p className="ms-dialog-text">{SETS_ACCOUNT_BY_BUTTON}</p>}
      {running && (
        <p className="ms-update-done" role="status">
          <StateIndicator state="working" dot label="Updating" />
          Takes a few minutes, and goes on if you close this.
        </p>
      )}
      {ran && (
        <p className="ms-dialog-text" role="status">
          The update ran. Waiting for {name} to connect with the new version…
        </p>
      )}
      {update?.state === "failed" && (
        <>
          <ErrorState message="The update failed:" />
          <pre className="ms-update-said">{update.said}</pre>
        </>
      )}
      {error && <ErrorState message={error} />}
      {open && !!working && <p>{working === 1 ? "1 agent is" : `${working} agents are`} working now.</p>}
      {open && (
        <button type="button" className="primary" disabled={asking} onClick={() => void start()}>
          {update?.state === "failed" ? "Try again" : "Update"}
        </button>
      )}
      {!running && (
        // Open once the button couldn't do it.
        <details key={update?.state} open={update?.state === "failed"}>
          <summary>Update by hand</summary>
          <ToCopy
            label={`Update command. ${runHere()}`}
            text={installCommand(prefix, installer, { claudeAccounts: asks })}
          />
          {asks && !open && <p className="ms-dialog-text">{SETS_ACCOUNT}</p>}
        </details>
      )}
    </div>
  );
}

type MaySleepProps = { draft: HostDraft; onChange: (d: HostDraft) => void; failed: MachineInfo["commandFailed"] };

/** For a machine that suspends while nothing is connected to it. */
export const MaySleep = ({ draft, onChange, failed }: MaySleepProps) => (
  <>
    <div className="ms-field-label">
      <Switch label="It can sleep" checked={draft.maySleep} onChange={(maySleep) => onChange({ ...draft, maySleep })} />
      <InfoCard label="It can sleep">Lets it sleep when nothing is running there, and wakes it when needed.</InfoCard>
    </div>
    {draft.maySleep && (
      <>
        <CommandLine
          label={`Wake command on ${meatspaceHost()} (optional)`}
          hint={WAKE_HINT}
          value={draft.wakeCommand}
          failed={failed?.wake}
          onSet={(wakeCommand) => onChange({ ...draft, wakeCommand })}
        />
        <CommandLine
          label={`Sleep command on ${meatspaceHost()} (optional)`}
          hint={SLEEP_HINT}
          value={draft.sleepCommand}
          failed={failed?.sleep}
          onSet={(sleepCommand) => onChange({ ...draft, sleepCommand })}
        />
      </>
    )}
  </>
);

type CommandLineProps = {
  label: string;
  hint: string;
  value: string;
  failed?: string | undefined;
  onSet: (value: string) => void;
};

/** A command Meatspace runs by itself: set on leaving the field, so that a half-typed one is never run. */
function CommandLine({ label, hint, value, failed, onSet }: CommandLineProps) {
  const [typed, setTyped] = useState<string>();
  const shown = typed ?? value;
  return (
    <TextField
      label={label}
      hint={hint}
      autoCapitalize="none"
      spellCheck={false}
      error={quoteProblem(shown) ?? (failed && `It failed: ${failed}`)}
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

function sitesAddressProblem(typed: string) {
  const address = typed.trim();
  if (!address || ClientHostSettings.shape.sitesAddress.safeParse(address).success) return undefined;
  return "Enter an https address without a path.";
}

/** Where the browser finds the Sites of the spaces there. */
export const SitesAddress = ({ name, draft, onChange }: SitesAddressProps) => (
  <TextField
    label="Address of its Sites"
    type="url"
    inputMode="url"
    autoCapitalize="none"
    spellCheck={false}
    placeholder="https://sites.example.com"
    error={sitesAddressProblem(draft.sitesAddress)}
    value={draft.sitesAddress}
    onChange={(e) => onChange({ ...draft, sitesAddress: e.target.value })}
    hint={`Sites are web pages agents make. To open those on ${name}, enter the https address, without a path, that your web server there forwards to port 8466 (unless changed).`}
  />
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

/** The same for the button, which always sends it where the command would have it. */
const SETS_ACCOUNT_BY_BUTTON = (
  <>
    Update also puts Claude there on Meatspace's account, also in sessions you start yourself (
    <code>--claude-accounts</code>). To keep its own login, update by hand and leave that out.
  </>
);

type InstallProps = { prefix: readonly string[]; installer: string; folders: readonly string[] };

/** The command that puts the client on a machine, with the folders its spaces may use, `folders` at first. */
function Install({ prefix, installer, folders: before }: InstallProps) {
  const [folders, setFolders] = useState(before.join("\n"));
  // Off for a machine with its own login to keep, as one that runs a Meatspace has.
  const [accounts, setAccounts] = useState(true);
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
      <Switch label="Put Claude there on Meatspace's account" checked={accounts} onChange={setAccounts} />
      <ToCopy
        label={`Install command. ${runHere()}. Takes a few minutes`}
        text={installCommand(prefix, installer, { folders: lines(folders), claudeAccounts: accounts })}
      />
    </>
  );
}
