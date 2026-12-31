import {
  CLIENT_COMMAND as CLIENT,
  type ClaudeAccount,
  ClaudeAccountList,
  type KeepAccountRequest,
  type MachineAccount,
  MachineAccounts,
  type NotShared,
} from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { api, errorText, postJson, putJson } from "../api";
import { meatspaceHost } from "../meatspaceHost";
import { LoginDialog } from "../terminals/CliLoginDialog";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { RowMark } from "../ui/RowMark";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { Status, type StatusKind } from "../ui/Status";
import { TreeCaret, TreeKeys } from "../ui/TreeItem";
import { useList } from "../useList";
import { usePolled } from "../usePolled";
import { ListRow } from "./ListRow";
import { ToCopy } from "./MachineStatus";
import { NewButton, Panel } from "./Panel";
import { sentence } from "./sentence";

const parseAccounts = (body: unknown) => ClaudeAccountList.parse(body);
const MACHINES = "/api/claude-accounts/machines";
const parseMachines = (body: unknown) => MachineAccounts.parse(body);
/** How often the machines are looked at again: one may have connected. */
const POLL_MS = 15_000;
/** Logins that end within this are said to. */
const SOON_MS = 7 * 24 * 3600_000;

const url = (host: string, path = "") => `/api/claude-accounts${path}?host=${encodeURIComponent(host)}`;

/** What's worth saying of an account after its email. */
function detail({ email, plan, organization, signInEnds }: ClaudeAccount) {
  const left = signInEnds ? Date.parse(signInEnds) - Date.now() : undefined;
  const ends =
    signInEnds && left !== undefined && left < SOON_MS
      ? left <= 0
        ? "login ended"
        : `login ends ${new Date(signInEnds).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
      : undefined;
  // A personal account's organisation is named after its email, which is already there.
  const org = organization?.includes(email) ? undefined : organization;
  const named = plan && plan.charAt(0).toUpperCase() + plan.slice(1);
  return sentence([named, org, ends].filter(Boolean).join(" · "));
}

/** One machine's accounts: the one in use ticked, Switch and Remove on the others, and Add account. */
function HostAccounts({
  host,
  depth,
  onSwitched,
  addingState,
  onAble,
}: {
  host: string;
  depth?: number;
  onSwitched?: () => unknown;
  /** Add account's button is outside, e.g. in the section's heading. */
  addingState?: [boolean, (adding: boolean) => void];
  /** Whether an account can be added, for that button. */
  onAble?: (able: boolean) => void;
}) {
  const { list, error, refresh } = useList(url(host), parseAccounts);
  const [switching, setSwitching] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [removing, setRemoving] = useState<ClaudeAccount>();
  const own = useState(false);
  const [adding, setAdding] = addingState ?? own;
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

  const able = !!list && !list.unsupported && !error;
  useEffect(() => onAble?.(able), [onAble, able]);

  if (error) return <ErrorState message={error} onRetry={() => void refresh()} />;
  if (!list) return <LoadingState />;
  if (list.unsupported) return <Row muted>{list.unsupported}</Row>;
  return (
    <>
      {!addingState && (
        <Row depth={depth} icons={<Icon name="plus" />} muted onOpen={() => setAdding(true)}>
          Add account
        </Row>
      )}
      {list.accounts.length === 0 && <EmptyState label="No Claude account yet" />}
      {list.accounts.map((account) => (
        <ListRow
          key={account.id}
          depth={depth}
          icons={<RowMark on={account.live} glyph="check" label="In use" />}
          title={[account.email, detail(account)].filter(Boolean).join(" · ")}
          actions={
            !account.live && (
              <button type="button" disabled={!!switching} onClick={() => void switchTo(account)}>
                {switching === account.id ? "Switching…" : "Switch"}
              </button>
            )
          }
          menu={
            account.live
              ? undefined
              : [{ label: "Remove", icon: "trash", danger: true, onSelect: () => setRemoving(account) }]
          }
          name={account.email}
          detail={detail(account)}
        />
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
const WHY: Record<Exclude<NotShared, "no-client">, { text: string; kind: StatusKind; word: string }> = {
  offline: { text: "Offline. Changes when it's back", kind: "off", word: "Offline" },
  asleep: { text: "Asleep. Changes when it wakes", kind: "off", word: "Asleep" },
  busy: { text: "Claude is busy there. Trying again", kind: "off", word: "Waiting" },
  update: { text: "Needs a client update", kind: "setup", word: "Needs setup" },
  off: { text: "Needs turning on there", kind: "setup", word: "Needs setup" },
  unsaved: { text: "Couldn't save its own login, so it wasn't switched", kind: "bad", word: "Failed" },
  failed: { text: "Couldn't switch. Trying again", kind: "bad", word: "Failed" },
  unsupported: { text: "Not supported on macOS", kind: "off", word: "Off" },
  "api-key": { text: "Uses an API key", kind: "off", word: "Off" },
};

/** Why none of the other machines gets this one's login. */
const NOT_GIVEN: Record<NonNullable<MachineAccounts["notGiven"]>, string> = {
  unsupported: "not shared: Meatspace runs on a Mac",
  "logged-out": "not shared: there's no Claude account here, so each uses its own",
  "ran-out": "not shared: the login here ran out",
  organization: "not shared: this login can act for an organization",
};

/** Why the accounts of a machine that's kept on its own can't be seen. */
const OWN_WHY: Partial<Record<NotShared, string>> = {
  offline: " · offline",
  asleep: " · asleep",
  off: " · needs turning on there to switch it here",
  update: " · needs a client update",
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
        <p className="ms-dialog-text">Need the Meatspace client, added under Other machines: {without.join(", ")}</p>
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

type OtherProps = {
  machine: MachineAccount;
  /** This machine has no account to give. */
  noAccount: boolean;
  onOpen: () => void;
};

/** A machine that isn't on this one's account: why, or its own accounts if the user keeps it on those. */
function OtherMachine({ machine, noAccount, onOpen }: OtherProps) {
  const { name, own, why } = machine;
  const [open, setOpen] = useState(false);
  const accounts = own && !why;
  const said = reason(machine);
  // With no account here there's none to set it up for.
  if (!own && (!said || noAccount)) return null;
  const detail = said?.text ?? `Kept on its own account${(!noAccount && why && OWN_WHY[why]) || ""}`;
  return (
    <>
      <TreeKeys open={accounts ? open : undefined} onToggle={setOpen}>
        <ListRow
          title={`${name} · ${detail}`}
          onOpen={onOpen}
          name={name}
          detail={detail}
          status={said && <Status kind={said.kind} word={said.word} />}
          actions={accounts && <TreeCaret name={name} open={open} onToggle={setOpen} />}
        />
      </TreeKeys>
      {accounts && open && <HostAccounts host={name} depth={1} />}
    </>
  );
}

/**
 * Admin › Accounts & defaults: the Claude accounts of this machine, whose current one the others are on too. Of those it names
 * the ones that aren't.
 */
export function ClaudeAccounts() {
  const { value, error, refresh } = usePolled(MACHINES, parseMachines, POLL_MS);
  const [open, setOpen] = useState(false);
  const adding = useState(false);
  const [able, setAble] = useState(false);
  return (
    <Panel
      title="Claude accounts"
      about="Your Claude agents run on the account in use, including on other machines that share it."
      action={able && <NewButton label="Add account" onClick={() => adding[1](true)} />}
    >
      <HostAccounts host={meatspaceHost()} onSwitched={refresh} addingState={adding} onAble={setAble} />
      {error && <ErrorState message={error} onRetry={() => void refresh()} />}
      {value && value.machines.length > 0 && (
        <>
          <ListRow
            onOpen={() => setOpen(true)}
            title={`Other machines · ${sharing(value)}`}
            name="Other machines"
            detail={sentence(sharing(value))}
          />
          {value.machines.map((machine) => (
            <OtherMachine
              key={machine.name}
              machine={machine}
              noAccount={value.notGiven === "logged-out"}
              onOpen={() => setOpen(true)}
            />
          ))}
          {open && <OtherMachines machines={value.machines} onChanged={refresh} onClose={() => setOpen(false)} />}
        </>
      )}
    </Panel>
  );
}
