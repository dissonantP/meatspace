import { type LinkGives, type LinkInfo, LinkSitesAddress, LoosestMode, type MachineLevel } from "@meatspace/shared";
import { useRef, useState } from "react";
import { ToCopy } from "../admin/MachineStatus";
import { Panel } from "../admin/Panel";
import { useTaking } from "../admin/taking";
import { errorText } from "../api";
import { HandoverPanels } from "../handover/HandoverPanels";
import { Link } from "../Link";
import { modeName } from "../roles";
import type { Spaces } from "../spaces/spaces";
import { useTasks } from "../tasks/tasks";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { RadioOptions, Select, Switch, TextField } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { UnsavedDialog, useUnsavedGuard } from "../ui/UnsavedChanges";
import { CopiedFrom } from "./CopiedFrom";
import { approveLink, askToApprove, changeLink, removeLink, setUpByHand } from "./linked";
import { OfferPick } from "./OfferPick";
import { SpacePick } from "./SpacePick";
import "../admin/copy.css";
import "./linked.css";

const MODE_ABOUTS: Record<LoosestMode, string> = {
  default: "Agents ask before they change files or run commands.",
  acceptEdits: "Agents change files without asking, and ask before they run commands.",
  auto: "Agents decide by themselves what's safe to do without asking.",
  bypassPermissions: "Agents never ask.",
};
const MODES = LoosestMode.options.map((value) => ({ value, label: modeName(value) }));

/** `itAsks`: its people see and use spaces here; one made to a machine only has its agents' messages. */
const levels = (name: string, itAsks: boolean): { value: MachineLevel; label: string; about: string }[] => [
  {
    value: "isolated",
    label: "Isolated",
    about: itAsks ? `${name} can read their chats, but can't send anything.` : `Agents on ${name} can't send anything.`,
  },
  {
    value: "replies-only",
    label: "Replies only",
    about: `${itAsks ? name : `Agents on ${name}`} can only answer messages sent from here. Agents here handle those answers in Ask mode.`,
  },
  {
    value: "chat-only",
    label: "Chat only",
    about: `${itAsks ? name : `Agents on ${name}`} can send messages, marked as from ${name}. Agents here are told to check with you, on this Meatspace, before acting on one, and run in Ask mode until you write there or change the mode. Agents here can still read files, which ${name} may see in the reply, and do what you've already allowed.`,
  },
  {
    value: "full",
    label: "Full access",
    about: itAsks
      ? `${name} can write as you in them, answer what agents ask, stop agents or change their settings, and open their Sites. If ${name} gets hacked, this machine is too.`
      : `Agents here act on their messages as if from each other. If ${name} gets hacked, this machine is too.`,
  },
];

/** What's asked about before it's given, in the words the setting has in the dialog, so it's clear which one to turn off. */
const ASKS = {
  full: {
    title: (name: string) => `Give ${name} full access?`,
    primary: "Give full access",
    text: (name: string, itAsks: boolean, { terminals, workers }: LinkGives) =>
      itAsks
        ? `${name} can do everything you can do here: write as you, approve what agents ask to do, stop agents or change their settings, and open their Sites, running the commands a Site lists. So it can run commands on this machine. It can't change a Site's files itself, but agents here still do when it asks them, and so can a terminal it opens here while terminals are switched on.${terminals ? "" : ` It can't open terminals here unless you also turn on “Let ${name} open terminals here”.`}${workers ? "" : ` Its agents can't start agents here unless you also turn on “Let agents on ${name} start agents here”.`} If ${name} gets hacked, this machine is too.`
        : `Agents here will act on messages from agents on ${name} as if from each other.${workers ? "" : ` Those agents can't start agents here unless you also turn on “Let agents on ${name} start agents here”.`}`,
  },
  terminals: {
    title: (name: string) => `Let ${name} open terminals here?`,
    primary: "Allow terminals",
    text: (name: string) =>
      `From ${name}, a terminal can be opened in the spaces shared with it. What's typed there runs on this machine without asking, whatever the permission mode, and can reach more than those spaces. An agent on ${name} could also find a way to run commands here this way, through a Site page on ${name} or the account its Meatspace runs as.`,
  },
  workers: {
    title: (name: string) => `Let agents on ${name} start agents here?`,
    primary: "Allow them",
    text: (name: string) =>
      `Agents on ${name} can then start agents here, which run what they're told. They start under the spaces shared with ${name}, in a mode no looser than the one set here, and ${name} can delete the ones it started. Turning this off stops new ones; those already started stay and go on.`,
  },
  account: {
    title: (name: string) => `Let ${name} use this machine's Claude login?`,
    primary: "Lend it",
    text: () =>
      "Whoever controls that machine can use your Claude account while it has the login, which lasts some hours.",
  },
};

/** What it takes by hand for the other end to be let in; only until it has been, and only if asking there can't. */
function Setup({ link }: { link: LinkInfo }) {
  if (link.joined) return null;
  if (link.key && !link.ask)
    return (
      <>
        <p className="ms-dialog-text">
          By hand: on the other Meatspace, Add link › Other ways › Use a key from the other Meatspace.
        </p>
        <ToCopy label="This link's key" text={link.key} />
      </>
    );
  if (link.line && !link.wroteLine)
    return <ToCopy label="Add this line to ~/.ssh/authorized_keys on this machine" text={link.line} />;
  return null;
}

/** A link this side dials that the other hasn't approved: how asking stands, and asking again. */
function Asking({ link, onAsk, onByHand }: { link: LinkInfo; onAsk: () => void; onByHand: () => void }) {
  const { ask } = link;
  // One that can't be asked there is set up by hand alone.
  if (link.joined || !link.key || (!ask && !link.canAsk)) return null;
  if (ask?.state === "waiting")
    return (
      <p className="ms-dialog-text" role="status">
        Now open Meatspace on the other machine and approve it in Admin › Links. It shows this code:
        <strong className="ms-linked-code">{ask.code}</strong>
      </p>
    );
  return (
    <div className="ms-linked-changed">
      {ask?.state === "gone" && <ErrorState message="It was rejected there, or waited too long." />}
      {ask?.state === "failed" && <ErrorState message={`Couldn't ask it over SSH: ${ask.error}`} />}
      <button type="button" onClick={onAsk}>
        {ask ? "Ask again" : "Ask it to approve"}
      </button>
      {ask && (
        <button type="button" onClick={onByHand}>
          Set up by hand
        </button>
      )}
    </div>
  );
}

/** Which side needs an update to work with the other, and how that's done. */
function Behind({ link }: { link: LinkInfo }) {
  if (link.behind === "us")
    return (
      <p className="ms-dialog-text" role="status">
        This Meatspace needs an update to work with {link.name}.{" "}
        <Link to={{ view: "admin", section: "overview" }}>Update this Meatspace</Link>
      </p>
    );
  if (link.behind !== "them") return null;
  return (
    <p className="ms-dialog-text" role="status">
      {link.name} needs an update to work with this Meatspace. Update it there, in Admin › Overview, or by hand if
      there's no Update button.
    </p>
  );
}

/** How the link is doing, and what's to be done if it isn't. */
function Status({ link, onApprove }: { link: LinkInfo; onApprove: () => void }) {
  if (link.changed)
    return (
      <div className="ms-linked-changed" role="alert">
        <ErrorState message={`Nothing goes over this link: ${link.error}.`} />
        <button type="button" onClick={onApprove}>
          Approve
        </button>
      </div>
    );
  if (!link.on || (!link.joined && link.key)) return null;
  if (link.reachable) return <p className="ms-dialog-text">Connected</p>;
  const why = link.error ? `: ${link.error}` : "";
  if (!link.joined) return <p className="ms-dialog-text">Not connected yet{why}</p>;
  return <ErrorState message={`Not connected${why}`} />;
}

/** The question before removing a link, with what goes and what stays. */
function RemoveLink({
  link,
  onRemove,
  onClose,
}: {
  link: LinkInfo;
  onRemove: () => Promise<unknown>;
  onClose: () => void;
}) {
  const waiting =
    link.waiting === 1
      ? "1 waiting message is dropped. "
      : link.waiting
        ? `${link.waiting} waiting messages are dropped. `
        : "";
  const line =
    link.kind !== "accept"
      ? ""
      : link.wroteLine
        ? " Its line is taken out of ~/.ssh/authorized_keys."
        : " Take its line out of ~/.ssh/authorized_keys.";
  const lent = link.gives.account ? " A login lent to it works there for some hours yet." : "";
  const { tasks } = useTasks();
  const made = tasks?.filter((t) => t.link === link.id).map((t) => `“${t.name}”`);
  const schedules = made?.length ? ` Schedules made from ${link.name} stay: ${made.join(", ")}.` : "";
  const spaces = link.made.length ? ` Spaces its agents made here stay: ${link.made.join(", ")}.` : "";
  return (
    <ConfirmDelete
      name={link.name}
      verb="Remove"
      what={
        <>
          {`${waiting}Messages already in chats stay, and so does what either side took from the other.${schedules}${spaces}${lent}`}
          {line && <p>{line.trim()}</p>}
        </>
      }
      onDelete={onRemove}
      onClose={onClose}
    />
  );
}

/** Whether these let the other end's user open terminals here. */
const opensTerminals = ({ level, terminals }: LinkGives) => level === "full" && terminals;

/** Whether these let the other end's agents have agents started here. */
const startsWorkers = ({ level, workers }: LinkGives) => level === "full" && workers;

type Props = { link: LinkInfo; data: Spaces; onChanged: () => Promise<unknown>; onRemoved: () => void };

/** What was changed here and not saved yet. */
type Edit = { name?: string; on?: boolean; notify?: boolean; sitesAddress?: string; gives?: Partial<LinkGives> };

/** Where the other side's Sites are without anything typed, and what to type if that's nowhere. */
function sitesHint({ name, saidAddress, operate }: LinkInfo, typed: boolean) {
  if (typed)
    return saidAddress
      ? `What you type here is used. Empty it to use ${saidAddress}, which ${name} says it's at.`
      : `What you type here is used. Empty it to use the one ${name} says.`;
  if (saidAddress) return `${name} says it's at ${saidAddress}, which is used unless you type another.`;
  if (saidAddress === null)
    return `${name} hasn't been reached over https, so its Sites can't open here. Open it over https, or type its https address.`;
  if (!operate) return `Comes by itself once ${name} gives you full access.`;
  return `${name} hasn't said its address. Update it there, or type its https address.`;
}

/** What of the changes was made after `sent` was, and so isn't saved yet. */
function unsent({ gives, ...now }: Edit, sent: Edit): Edit {
  const since = <T extends object>(a: T, b: T | undefined) =>
    Object.fromEntries(Object.entries(a).filter(([k, v]) => v !== b?.[k as keyof T])) as Partial<T>;
  const { gives: given, ...rest } = sent;
  return { ...since(now, rest), ...(gives && { gives: since(gives, given) }) };
}

/** Whether `left` holds any change at all. */
const changed = ({ gives, ...rest }: Edit) => Object.keys(rest).length + Object.keys(gives ?? {}).length > 0;

/** One link: how it is, what the other end gets (saved by Save), what's copied from it, and removing it. */
export function LinkSettings({ link, data, onChanged, onRemoved }: Props) {
  const [edit, setEdit] = useState<Edit>({});
  const name = edit.name ?? link.name;
  const on = edit.on ?? link.on;
  const notify = edit.notify ?? link.notify;
  const gives: LinkGives = { ...link.gives, ...edit.gives };
  const sitesAddress = edit.sitesAddress ?? link.sitesAddress ?? "";
  const badAddress = !LinkSitesAddress.safeParse(sitesAddress.trim()).success;
  const dirty =
    name !== link.name ||
    on !== link.on ||
    notify !== link.notify ||
    sitesAddress !== (link.sitesAddress ?? "") ||
    JSON.stringify(gives) !== JSON.stringify(link.gives);
  const [removing, setRemoving] = useState(false);
  /** What's still to be agreed to before saving, the first one asked now. */
  const [confirming, setConfirming] = useState<(keyof typeof ASKS)[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const own = useTaking(60_000).value?.own;
  const leaving = useUnsavedGuard(dirty);
  const latest = useRef(edit);
  latest.current = edit;
  const act = (done: Promise<unknown>) => {
    setError(undefined);
    done.then(onChanged).catch((e) => setError(errorText(e)));
  };
  const save = async () => {
    setError(undefined);
    setSaving(true);
    const sent = edit;
    try {
      await changeLink(link.id, { name, on, notify, sitesAddress: sitesAddress.trim(), gives });
      // Saved: a new name moves the address, which isn't leaving.
      leaving.release();
      // Asked to save on the way out: on to there, unless more was changed meanwhile.
      if (!changed(unsent(latest.current, sent))) leaving.leave();
      await onChanged();
      setEdit((now) => unsent(now, sent));
    } catch (e) {
      // Stays, with the error by Save and the changes as they were.
      leaving.stay();
      setError(errorText(e));
    }
    leaving.rearm();
    setSaving(false);
  };
  // What lets the other side get commands run here is asked about first.
  const asks: (keyof typeof ASKS)[] = [
    ...(gives.level === "full" && link.gives.level !== "full" ? (["full"] as const) : []),
    ...(opensTerminals(gives) && !opensTerminals(link.gives) ? (["terminals"] as const) : []),
    ...(startsWorkers(gives) && !startsWorkers(link.gives) ? (["workers"] as const) : []),
    ...(gives.account && !link.gives.account ? (["account"] as const) : []),
  ];
  const unsavable = !name.trim()
    ? "while the name is empty"
    : badAddress
      ? "until the address for its Sites is an https address without a path"
      : undefined;
  const askedToSave = () => (asks.length ? setConfirming(asks) : void save());
  // What the last save said went wrong is about what was there then.
  const retype = (next: Edit | ((e: Edit) => Edit)) => {
    setError(undefined);
    setEdit(next);
  };
  const change = (of: Partial<LinkGives>) => retype((e) => ({ ...e, gives: { ...e.gives, ...of } }));
  // Its user can only be let in where its Meatspace can ask this one.
  const itAsks = link.kind !== "client";
  const removable = link.kind === "dial" || link.kind === "accept";
  const offered = own?.filter((i) => gives.items.includes(i.id)).length;
  return (
    <>
      <div className="ms-link-state">
        <Status link={link} onApprove={() => act(approveLink(link.id))} />
        <Behind link={link} />
        <Asking link={link} onAsk={() => act(askToApprove(link.id))} onByHand={() => act(setUpByHand(link.id))} />
        <Setup link={link} />
        {(link.joined || link.wroteLine) && gives.spaces.length === 0 && (
          <p className="ms-dialog-text">
            Nothing here is shared with it yet: choose below. What it shares with you is chosen there.
          </p>
        )}
      </div>
      {/* All that Save keeps. */}
      <div>
        <Panel title="Settings">
          <div className="ms-page-settings">
            <TextField label="Name" required value={name} onChange={(e) => retype({ ...edit, name: e.target.value })} />
            <Switch label="On" checked={on} onChange={(on) => retype({ ...edit, on })} />
            {/* Where this side can't ask (`asked`), none of its spaces show here. */}
            {link.kind !== "asked" && (
              <Switch
                label={`Notify me about ${link.name}'s spaces`}
                hint={
                  link.cannotNotify
                    ? `${link.name} needs a Meatspace update before it can notify you.`
                    : `When a space it shares with you is blocked, crashes or has new updates, as chosen in Admin › Notifications.`
                }
                checked={notify}
                onChange={(notify) => retype({ ...edit, notify })}
              />
            )}
            {/* Its spaces don't show here over an `asked` link, so neither do its Sites. */}
            {link.kind !== "asked" && (
              <TextField
                label={`Address for ${link.name}'s Sites`}
                type="url"
                inputMode="url"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={link.saidAddress ?? "https://meatspace.example.com"}
                value={sitesAddress}
                error={badAddress ? "Enter an https address without a path." : undefined}
                onChange={(e) => retype({ ...edit, sitesAddress: e.target.value })}
                hint={sitesHint(link, !!sitesAddress.trim())}
              />
            )}
            <div className="ms-linked-who">
              <SpacePick
                label={
                  itAsks
                    ? `Which spaces show up in ${link.name}'s sidebar`
                    : `Which spaces agents on ${link.name} can reach`
                }
                data={data}
                spaces={gives.spaces}
                onChange={(spaces) => change({ spaces })}
              />
              <RadioOptions
                label={`What ${link.name} can do in those spaces`}
                options={levels(link.name, itAsks)}
                value={gives.level}
                onChange={(level) => change({ level: level as MachineLevel })}
                stacked
              />
              {itAsks && gives.level === "full" && (
                <Switch
                  label={`Let ${link.name} open terminals here`}
                  hint={`From ${link.name}, you can open a terminal in the spaces shared with it. What's typed there runs on this machine without asking.`}
                  checked={gives.terminals}
                  onChange={(terminals) => change({ terminals })}
                />
              )}
              {gives.level === "full" && (
                <Switch
                  label={`Let agents on ${link.name} start agents here`}
                  hint={`Agents on ${link.name} can then start agents here, which run what they're told. It also takes “Agents on the main machine can create agents on other machines and linked Meatspaces” being on in Admin › Ephemeral environments.`}
                  checked={gives.workers}
                  onChange={(workers) => change({ workers })}
                />
              )}
              {itAsks && (
                <Select
                  label="Loosest permission mode it can reach"
                  hint={MODE_ABOUTS[gives.loosestMode]}
                  options={MODES}
                  value={gives.loosestMode}
                  onChange={(loosestMode) => change({ loosestMode: loosestMode as LoosestMode })}
                />
              )}
            </div>
          </div>
        </Panel>
        {itAsks && (
          <Panel
            title={`${link.name} may copy`}
            about={`Tick what ${link.name} is allowed to copy. It then picks what it wants under its own Admin › Links. What it got from you isn't offered back to you.`}
          >
            {own && (
              <p className="ms-copied-line">
                {offered} of {own.length} allowed; things you add later start unticked
              </p>
            )}
            {own && <OfferPick own={own} picked={gives.items} onChange={(items) => change({ items })} />}
            <Switch
              label="Can use this machine's Claude login"
              hint={`Agents on ${link.name} then use your Claude account and its limits.`}
              checked={gives.account}
              onChange={(account) => change({ account })}
            />
          </Panel>
        )}
      </div>
      <CopiedFrom link={link} />
      {removable && link.on && <HandoverPanels link={link} data={data} />}
      {removable && (
        <button type="button" className="ms-delete" onClick={() => setRemoving(true)}>
          Remove
        </button>
      )}
      {/* Last on the page, so it stays at the bottom of the window wherever the page is scrolled. */}
      <div className="ms-link-save">
        {error && <ErrorState message={error} />}
        {unsavable ? (
          <span className="ms-link-unsavable">{!name.trim() ? "Name is empty" : "Sites address isn't valid"}</span>
        ) : (
          dirty && !error && <span className="ms-row-detail">Not saved yet</span>
        )}
        <button type="button" className="primary" disabled={!dirty || saving || !!unsavable} onClick={askedToSave}>
          Save
        </button>
      </div>
      {confirming[0] && (
        <Dialog
          title={ASKS[confirming[0]].title(link.name)}
          narrow
          primary={ASKS[confirming[0]].primary}
          onPrimary={() => {
            setConfirming(confirming.slice(1));
            if (confirming.length === 1) void save();
          }}
          onClose={() => {
            setConfirming([]);
            leaving.stay();
          }}
        >
          <p className="ms-dialog-text">
            {ASKS[confirming[0]].text(link.name, itAsks, gives)} Only do this if you trust them completely.
          </p>
        </Dialog>
      )}
      {removing && (
        <RemoveLink
          link={link}
          onRemove={async () => {
            await removeLink(link.id);
            leaving.release();
            onRemoved();
          }}
          onClose={() => setRemoving(false)}
        />
      )}
      {leaving.asked && !confirming[0] && (
        <UnsavedDialog
          what={`Your changes to ${link.name} ${unsavable ? `can't be saved ${unsavable}` : "aren't saved"}.`}
          onSave={askedToSave}
          saving={saving}
          saveDisabled={!!unsavable}
          onDiscard={leaving.leave}
          onStay={leaving.stay}
        />
      )}
    </>
  );
}
