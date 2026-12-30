import {
  CLIENT_COMMAND as CLIENT,
  type ClaudeAccount,
  ClaudeAccountList,
  type KeepAccountRequest,
  type MachineAccount,
  MachineAccounts,
  type NotShared,
} from "@meatspace/shared";
import { useCallback, useState } from "react";
import { api, errorText, postJson, putJson } from "../api";
import { meatspaceHost } from "../meatspaceHost";
import { LoginDialog } from "../terminals/CliLoginDialog";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { RowMark } from "../ui/RowMark";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { StatusMark, type StatusTone } from "../ui/StatusMark";
import { TreeCaret, TreeKeys } from "../ui/TreeItem";
import { useList } from "../useList";
import { usePolled } from "../usePolled";
import { ToCopy } from "./MachineStatus";
import { Panel } from "./Panel";

const parseAccounts = (body: unknown) => ClaudeAccountList.parse(body);
const MACHINES = "/api/claude-accounts/machines";
const parseMachines = (body: unknown) => MachineAccounts.parse(body);
/** How often the machines are looked at again: one may have connected. */
const POLL_MS = 15_000;
/** Sign-ins that end within this are said to. */
const SOON_MS = 7 * 24 * 3600_000;

const url = (host: string, path = "") => `/api/claude-accounts${path}?host=${encodeURIComponent(host)}`;

/** What's worth saying of an account after its email. */
function detail({ email, plan, organization, signInEnds }: ClaudeAccount) {
  const left = signInEnds ? Date.parse(signInEnds) - Date.now() : undefined;
  const ends =
    signInEnds && left !== undefined && left < SOON_MS
      ? left <= 0
        ? "sign-in ended"
        : `sign-in ends ${new Date(signInEnds).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
      : undefined;
  // A personal account's organisation is named after its email, which is already there.
  const org = organization?.includes(email) ? undefined : organization;
  const named = plan && plan.charAt(0).toUpperCase() + plan.slice(1);
  return [named, org, ends].filter(Boolean).join(" · ");
}

/** One machine's accounts: the one in use ticked, Switch and Remove on the others, and Add account. */
function HostAccounts({ host, depth, onSwitched }: { host: string; depth?: number; onSwitched?: () => unknown }) {
  const { list, error, refresh } = useList(url(host), parseAccounts);
  const [switching, setSwitching] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [removing, setRemoving] = useState<ClaudeAccount>();
  const [adding, setAdding] = useState(false);
  const start = useCallback(() => postJson(url(host, "/add"), {}), [host]);

  const switchTo = async ({ id }: ClaudeAccount) => {
    setSwitching(id);
    setFailed(undefined);
    try {
      await postJson(url(host, `/${id}/switch`), {});
      await Promise.all([refresh(), onSwitched?.()]);
    } catch (e) {
      setFailed(errorText(e));
    }
    setSwitching(undefined);
  };

  if (error) return <ErrorState message={error} onRetry={() => void refresh()} />;
  if (!list) return <LoadingState />;
  if (list.unsupported) return <Row muted>{list.unsupported}</Row>;
  return (
    <>
      <Row depth={depth} icons={<Icon name="plus" />} muted onOpen={() => setAdding(true)}>
        Add account
      </Row>
      {list.accounts.map((account) => (
        <Row
          key={account.id}
          depth={depth}
          icons={<RowMark on={account.live} glyph="check" label="In use" />}
          title={[account.email, detail(account)].filter(Boolean).join(" · ")}
          actions={
            !account.live && (
              <button
                type="button"
                className="ms-account-switch"
                disabled={!!switching}
                onClick={() => void switchTo(account)}
              >
                {switching === account.id ? "Switching…" : "Switch"}
              </button>
            )
          }
          menu={
            account.live
              ? undefined
              : [{ label: "Remove", icon: "trash", danger: true, onSelect: () => setRemoving(account) }]
          }
        >
          <span className="ms-account">{account.email}</span>{" "}
          <span className="ms-row-detail">{detail(account) && `· ${detail(account)}`}</span>
        </Row>
      ))}
      {failed && <ErrorState message={failed} />}
      {adding && (
        <LoginDialog
          title="Add Claude account"
          start={start}
          onClose={() => {
            setAdding(false);
            void refresh();
          }}
        />
      )}
      {removing && (
        <ConfirmDelete
          name={removing.email}
          verb="Remove"
          onDelete={async () => {
            await api(url(host, `/${removing.id}`), { method: "DELETE" });
            setRemoving(undefined);
            await refresh();
          }}
          onClose={() => setRemoving(undefined)}
        />
      )}
    </>
  );
}

/** Why a machine isn't on the account, and how that reads: it comes right by itself, needs the user, or can't be. */
const WHY: Record<Exclude<NotShared, "no-client">, { text: string; tone: StatusTone }> = {
  offline: { text: "Offline. Changes when it's back", tone: "unknown" },
  asleep: { text: "Asleep. Changes when it wakes", tone: "unknown" },
  busy: { text: "Claude is busy there. Trying again", tone: "unknown" },
  update: { text: "Needs a client update, in Hosts", tone: "bad" },
  off: { text: "Needs turning on there", tone: "bad" },
  unsaved: { text: "Couldn't save its own login, so it wasn't switched", tone: "bad" },
  failed: { text: "Couldn't switch. Trying again", tone: "bad" },
  unsupported: { text: "Not supported on macOS", tone: "off" },
  "api-key": { text: "Uses an API key", tone: "off" },
};

/** Why none of the other machines gets this one's login. */
const NOT_GIVEN: Record<NonNullable<MachineAccounts["notGiven"]>, string> = {
  unsupported: "not shared: Meatspace runs on a Mac",
  "logged-out": "own logins: logged out here",
  "ran-out": "not shared: the login here ran out",
  organization: "not shared: this login can act for an organization",
};

/** Why the accounts of a machine that's kept on its own can't be seen. */
const OWN_WHY: Partial<Record<NotShared, string>> = {
  offline: " · offline",
  asleep: " · asleep",
  off: " · needs turning on there to switch it here",
  update: " · needs a client update, in Hosts",
};

/** What's to be said of a machine, given that one on its own account isn't meant to be on this one. */
function reason({ own, why }: MachineAccount) {
  if (!why || why === "no-client") return undefined;
  return own && why !== "busy" && why !== "failed" ? undefined : WHY[why];
}

type OthersProps = {
  machines: MachineAccount[];
  onChanged: () => Promise<unknown>;
  onClose: () => void;
};

/** Which machines are on this one's account, each with a switch. */
function OtherMachines({ machines, onChanged, onClose }: OthersProps) {
  // As just set, until the machine has answered.
  const [setting, setSetting] = useState<Record<string, boolean>>({});
  const [failed, setFailed] = useState<string>();
  const keep = async (name: string, own: boolean) => {
    setFailed(undefined);
    setSetting((s) => ({ ...s, [name]: own }));
    try {
      await putJson(`${MACHINES}/${encodeURIComponent(name)}`, { own } satisfies KeepAccountRequest);
      await onChanged();
    } catch (e) {
      setFailed(errorText(e));
    }
    setSetting(({ [name]: _, ...others }) => others);
  };
  const without = machines.filter((m) => m.why === "no-client").map((m) => m.name);
  const able = machines.filter((m) => m.why !== "no-client");
  return (
    <Dialog title="Other machines" onClose={onClose}>
      {able.length > 0 && <p className="ms-dialog-text">Share this account with</p>}
      <div className="ms-switches">
        {able.map((machine) => {
          const { name, own, why } = machine;
          const said = reason(machine);
          return (
            <div key={name}>
              <Switch label={name} checked={!(setting[name] ?? own)} onChange={(shared) => void keep(name, !shared)} />
              {why === "off" ? (
                <ToCopy label={`To turn it on, run on ${name}`} text={`${CLIENT} claude-accounts on`} />
              ) : (
                (said || why === "offline") && <p className="ms-dialog-text">{said?.text ?? "Offline"}</p>
              )}
            </div>
          );
        })}
      </div>
      {without.length > 0 && (
        <p className="ms-dialog-text">Need the Meatspace client, in Hosts: {without.join(", ")}</p>
      )}
      {failed && <ErrorState message={failed} />}
    </Dialog>
  );
}

/** How many of the machines that are to be on the account are. */
function sharing({ machines, notGiven }: MachineAccounts): string {
  const able = machines.filter((m) => m.why !== "no-client");
  if (!able.length) return "need the Meatspace client";
  const meant = able.filter((m) => !m.own);
  if (!meant.length) return "on their own accounts";
  if (notGiven) return NOT_GIVEN[notGiven];
  return `${meant.filter((m) => m.shared).length} of ${meant.length} on this account`;
}

/** A machine that isn't on this one's account: why, or its own accounts if the user keeps it on those. */
function OtherMachine({ machine, onOpen }: { machine: MachineAccount; onOpen: () => void }) {
  const { name, own, why } = machine;
  const [open, setOpen] = useState(false);
  const accounts = own && !why;
  const said = reason(machine);
  if (!own && !said) return null;
  const detail = said?.text ?? `kept on its own account${(why && OWN_WHY[why]) ?? ""}`;
  return (
    <>
      <TreeKeys open={accounts ? open : undefined} onToggle={setOpen}>
        <Row
          icons={said ? <StatusMark tone={said.tone} label={said.text} /> : <Icon name="server" />}
          title={`${name} · ${detail}`}
          onOpen={onOpen}
          actions={accounts && <TreeCaret name={name} open={open} onToggle={setOpen} />}
        >
          <span className="ms-account">{name}</span> <span className="ms-row-detail">· {detail}</span>
        </Row>
      </TreeKeys>
      {accounts && open && <HostAccounts host={name} depth={1} />}
    </>
  );
}

/**
 * Admin › Agent CLIs: the Claude accounts of this machine, whose current one the others are on too. Of those it names
 * the ones that aren't.
 */
export function ClaudeAccounts() {
  const { value, error, refresh } = usePolled(MACHINES, parseMachines, POLL_MS);
  const [open, setOpen] = useState(false);
  return (
    <Panel
      title="Claude accounts"
      about="Your Claude agents run on the account in use, including on other machines that share it."
    >
      <HostAccounts host={meatspaceHost()} onSwitched={refresh} />
      {error && <ErrorState message={error} onRetry={() => void refresh()} />}
      {value && value.machines.length > 0 && (
        <>
          <Row icons={<Icon name="server" />} onOpen={() => setOpen(true)} title={`Other machines · ${sharing(value)}`}>
            <span className="ms-account">Other machines</span> <span className="ms-row-detail">· {sharing(value)}</span>
          </Row>
          {value.machines.map((machine) => (
            <OtherMachine key={machine.name} machine={machine} onOpen={() => setOpen(true)} />
          ))}
          {open && <OtherMachines machines={value.machines} onChanged={refresh} onClose={() => setOpen(false)} />}
        </>
      )}
    </Panel>
  );
}
