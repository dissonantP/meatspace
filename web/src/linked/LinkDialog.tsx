import { type LinkGives, type LinkInfo, LoosestMode, type MachineLevel, opensSpaces } from "@meatspace/shared";
import { useState } from "react";
import { ToCopy } from "../admin/MachineStatus";
import { useTaking } from "../admin/taking";
import { errorText } from "../api";
import { modeName } from "../roles";
import type { Spaces } from "../spaces/spaces";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { RadioOptions, Switch, TextField } from "../ui/Field";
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
const MODES = LoosestMode.options.map((value) => ({ value, label: modeName(value), about: MODE_ABOUTS[value] }));

const LEVELS: { value: MachineLevel; label: string; about: string }[] = [
  { value: "isolated", label: "Isolated", about: "Nothing, not even replies." },
  { value: "replies-only", label: "Replies only", about: "Only answers to agents that wrote to them first." },
  {
    value: "chat-only",
    label: "Chat only",
    about: "Messages to any agent. Agents are told not to run commands or change files for them.",
  },
  {
    value: "full",
    label: "Full access",
    about: "Messages that agents act on as if from each other, so they can get commands run on this machine.",
  },
];

/** What's asked about before it's given, in the words the setting has in the dialog, so it's clear which one to turn off. */
const ASKS = {
  user: {
    title: (name: string) => `Let people using Meatspace on ${name} read and write in this one's chats?`,
    primary: "Let them read and write",
    text: "Agents treat what they write as coming from you, so they can get commands run on this machine.",
  },
  full: {
    title: (name: string) => `Give agents on ${name} full access?`,
    primary: "Give full access",
    text: "This Meatspace's agents will act on their messages as if from each other, so they can get commands run on this machine.",
  },
  operate: {
    title: (name: string) => `Let people using Meatspace on ${name} approve, stop and change this one's agents?`,
    primary: "Let them",
    text: "By approving what agents ask to do, and changing how much they do without asking, they can get commands run on this machine.",
  },
  account: {
    title: (name: string) => `Let ${name} use this machine's Claude login?`,
    primary: "Lend it",
    text: "Whoever controls that machine can use your Claude account while it has the login, which lasts some hours.",
  },
};

/** Operating comes with seeing and writing here: without that, its switch gives nothing. */
const operates = (gives: LinkGives) => gives.user && gives.operate;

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
  return (
    <ConfirmDelete
      name={link.name}
      verb="Remove"
      what={`${waiting}Messages already in chats stay, and so does what either side took from the other.${lent}${line}`}
      onDelete={onRemove}
      onClose={onClose}
    />
  );
}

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
    ...(gives.user && !link.gives.user ? (["user"] as const) : []),
    ...(gives.level === "full" && link.gives.level !== "full" ? (["full"] as const) : []),
    ...(operates(gives) && !operates(link.gives) ? (["operate"] as const) : []),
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
        {(link.joined || link.wroteLine) && !gives.user && gives.level === "isolated" && (
          <p className="ms-dialog-text">
            Nothing here is shared with it yet: choose below. What it shares with you is chosen there.
          </p>
        )}
        <TextField label="Name" required value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <Switch label="On" checked={on} onChange={setOn} />
        {itAsks && (
          <div className="ms-linked-who">
            <fieldset className="ms-field ms-linked-spaces">
              <legend>People using Meatspace on {link.name}</legend>
              <Switch
                label="Can read and write in this Meatspace's chats"
                hint={`Its spaces show in the sidebar on ${link.name}, and agents treat what's written there as coming from you.`}
                checked={gives.user}
                onChange={(user) => change({ user })}
              />
              {gives.user && (
                <Switch
                  label="Can also approve what agents do, and stop or change them"
                  hint="Everything you can do in a chat, such as answering their questions, switching their model and attaching files."
                  checked={gives.operate}
                  onChange={(operate) => change({ operate })}
                />
              )}
              {gives.user && gives.operate && (
                <RadioOptions
                  label="How much they can let an agent do without asking, at most"
                  options={MODES}
                  value={gives.loosestMode}
                  onChange={(loosestMode) => change({ loosestMode: loosestMode as LoosestMode })}
                  stacked
                />
              )}
            </fieldset>
          </div>
        )}
        <div className="ms-linked-who">
          <RadioOptions
            label={`What agents on ${link.name} can send to this Meatspace's agents`}
            options={LEVELS}
            value={gives.level}
            onChange={(level) => change({ level: level as MachineLevel })}
            stacked
          />
          {opensSpaces(gives.level) && (
            <fieldset className="ms-field ms-linked-spaces">
              <legend>Spaces that agents on {link.name} can message</legend>
              <SpacePick data={data} spaces={gives.spaces} onChange={(spaces) => change({ spaces })} />
            </fieldset>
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
          <p className="ms-dialog-text">{ASKS[confirming[0]].text} Only do this if you trust them completely.</p>
        </Dialog>
      )}
      {removing && (
        <RemoveLink link={link} onRemove={() => removeLink(link.id).then(onClose)} onClose={() => setRemoving(false)} />
      )}
    </>
  );
}
