import { type LinkGives, type LinkInfo, LoosestMode, type MachineLevel } from "@meatspace/shared";
import { useState } from "react";
import { ToCopy } from "../admin/MachineStatus";
import { useTaking } from "../admin/taking";
import { errorText } from "../api";
import { modeName } from "../roles";
import type { Spaces } from "../spaces/spaces";
import { useTasks } from "../tasks/tasks";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { RadioOptions, Select, Switch, TextField } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { approveLink, askToApprove, changeLink, removeLink, setUpByHand } from "./linked";
import { OfferPick } from "./OfferPick";
import { SpacePick } from "./SpacePick";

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
    about: itAsks ? `${name} can see them, but can't send anything.` : `Agents on ${name} can't send anything.`,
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
      ? `${name} can write as you in them, answer what agents ask, and stop agents or change their settings. If ${name} gets hacked, this machine is too.`
      : `Agents here act on their messages as if from each other. If ${name} gets hacked, this machine is too.`,
  },
];

/** What's asked about before it's given, in the words the setting has in the dialog, so it's clear which one to turn off. */
const ASKS = {
  full: {
    title: (name: string) => `Give ${name} full access?`,
    primary: "Give full access",
    text: (name: string, itAsks: boolean, terminals: boolean) =>
      itAsks
        ? `${name} can do everything you can do here: write as you, approve what agents ask to do, and stop agents or change their settings. So it can run commands on this machine.${terminals ? "" : ` It can't open terminals here unless you also turn on “Let ${name} open terminals here”.`} If ${name} gets hacked, this machine is too.`
        : `Agents here will act on messages from agents on ${name} as if from each other, so those can get commands run on this machine.`,
  },
  terminals: {
    title: (name: string) => `Let ${name} open terminals here?`,
    primary: "Allow terminals",
    text: (name: string) =>
      `From ${name}, a terminal can be opened in the spaces shared with it. What's typed there runs on this machine without asking, whatever the permission mode, and can reach more than those spaces. An agent on ${name} could also find a way to run commands here this way, through a Site page on ${name} or the account its Meatspace runs as.`,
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
  return (
    <ConfirmDelete
      name={link.name}
      verb="Remove"
      what={
        <>
          {`${waiting}Messages already in chats stay, and so does what either side took from the other.${schedules}${lent}`}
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

type Props = { link: LinkInfo; data: Spaces; onChanged: () => void; onClose: () => void };

/** One link's settings: what the other end gets, and how to let it in. */
export function LinkDialog({ link, data, onChanged, onClose }: Props) {
  const [name, setName] = useState(link.name);
  const [on, setOn] = useState(link.on);
  const [gives, setGives] = useState<LinkGives>(link.gives);
  const [removing, setRemoving] = useState(false);
  /** What's still to be agreed to before saving, the first one asked now. */
  const [confirming, setConfirming] = useState<(keyof typeof ASKS)[]>([]);
  const [error, setError] = useState<string>();
  const own = useTaking(60_000).value?.own;
  const act = (done: Promise<unknown>, after: () => void) => {
    setError(undefined);
    done.then(after).catch((e) => setError(errorText(e)));
  };
  const save = () => act(changeLink(link.id, { name, on, gives }), onClose);
  // What lets the other side get commands run here is asked about first.
  const asks: (keyof typeof ASKS)[] = [
    ...(gives.level === "full" && link.gives.level !== "full" ? (["full"] as const) : []),
    ...(opensTerminals(gives) && !opensTerminals(link.gives) ? (["terminals"] as const) : []),
    ...(gives.account && !link.gives.account ? (["account"] as const) : []),
  ];
  const change = (of: Partial<LinkGives>) => setGives({ ...gives, ...of });
  // Its user can only be let in where its Meatspace can ask this one.
  const itAsks = link.kind !== "client";
  const removable = link.kind === "dial" || link.kind === "accept";
  return (
    <>
      <Dialog
        title={link.name}
        primary="Save"
        onPrimary={() => (asks.length ? setConfirming(asks) : save())}
        onClose={onClose}
        footer={
          removable && (
            <button type="button" className="ms-delete" onClick={() => setRemoving(true)}>
              Remove
            </button>
          )
        }
      >
        <Status link={link} onApprove={() => act(approveLink(link.id), onChanged)} />
        <Asking
          link={link}
          onAsk={() => act(askToApprove(link.id), onChanged)}
          onByHand={() => act(setUpByHand(link.id), onChanged)}
        />
        <Setup link={link} />
        {(link.joined || link.wroteLine) && gives.spaces.length === 0 && (
          <p className="ms-dialog-text">
            Nothing here is shared with it yet: choose below. What it shares with you is chosen there.
          </p>
        )}
        <TextField label="Name" required value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <Switch label="On" checked={on} onChange={setOn} />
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
        {itAsks && (
          <fieldset className="ms-field ms-linked-spaces">
            <legend>What {link.name} can copy from this Meatspace</legend>
            <p className="ms-dialog-text ms-linked-note">
              Tick what it may copy. Nothing is copied until it's picked on {link.name}, under Admin › Sharing. Both
              sides can offer everything, as copies aren't offered back. What you add later isn't ticked.
            </p>
            {own && <OfferPick own={own} picked={gives.items} onChange={(items) => change({ items })} />}
            <Switch
              label="Can use this machine's Claude login"
              hint={`Agents on ${link.name} then use your Claude account and its limits.`}
              checked={gives.account}
              onChange={(account) => change({ account })}
            />
          </fieldset>
        )}
        {error && <ErrorState message={error} />}
      </Dialog>
      {confirming[0] && (
        <Dialog
          title={ASKS[confirming[0]].title(link.name)}
          narrow
          primary={ASKS[confirming[0]].primary}
          onPrimary={() => {
            setConfirming(confirming.slice(1));
            if (confirming.length === 1) save();
          }}
          onClose={() => setConfirming([])}
        >
          <p className="ms-dialog-text">
            {ASKS[confirming[0]].text(link.name, itAsks, gives.terminals)} Only do this if you trust them completely.
          </p>
        </Dialog>
      )}
      {removing && (
        <RemoveLink link={link} onRemove={() => removeLink(link.id).then(onClose)} onClose={() => setRemoving(false)} />
      )}
    </>
  );
}
