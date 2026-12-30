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

const MODES = LoosestMode.options.map((value) => ({ value, label: modeName(value) }));

const LEVELS: { value: MachineLevel; label: string }[] = [
  { value: "isolated", label: "Isolated" },
  { value: "replies-only", label: "Replies only" },
  { value: "chat-only", label: "Chat only" },
  { value: "full", label: "Full access" },
];

/** The settings asked about, in the words they have in the dialog, so it's clear which one to turn off. */
const USER = "See and write here as you";
const OPERATE = "Operate spaces here";
const LOGIN = "This machine's Claude login";

/** What's asked about before it's given. */
const ASKS = {
  user: {
    title: (name: string) => `Turn on “${USER}” for ${name}?`,
    primary: "Let them write as you",
    text: "Whoever uses that Meatspace can write in every space here, and it counts as you writing, so they can get commands run on this machine.",
  },
  full: {
    title: (name: string) => `Give agents on ${name} “Full access”?`,
    primary: "Give its agents full access",
    text: "What its agents write will count like an agent's here, so they can get commands run on this machine.",
  },
  operate: {
    title: (name: string) => `Turn on “${OPERATE}” for ${name}?`,
    primary: "Let them operate",
    text: "Whoever uses that Meatspace can approve what the agents here ask to do, stop them and switch their modes, and so get commands run on this machine.",
  },
  account: {
    title: (name: string) => `Lend ${name} “${LOGIN}”?`,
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
              <legend>A person on {link.name}</legend>
              <Switch label={USER} checked={gives.user} onChange={(user) => change({ user })} />
              {gives.user && (
                <Switch label={OPERATE} checked={gives.operate} onChange={(operate) => change({ operate })} />
              )}
              {gives.user && gives.operate && (
                <RadioOptions
                  label="Loosest permission mode they can set here"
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
            label={`Agents on ${link.name}`}
            options={LEVELS}
            value={gives.level}
            onChange={(level) => change({ level: level as MachineLevel })}
            stacked
          />
          {opensSpaces(gives.level) && (
            <fieldset className="ms-field ms-linked-spaces">
              <legend>Spaces they can message</legend>
              <SpacePick data={data} spaces={gives.spaces} onChange={(spaces) => change({ spaces })} />
            </fieldset>
          )}
        </div>
        {itAsks && (
          <fieldset className="ms-field ms-linked-spaces">
            <legend>What it can take</legend>
            <p className="ms-dialog-text ms-linked-note">
              Only an offer: nothing is copied until it's picked on {link.name}, under Admin › Sharing. Both sides can
              tick everything: what one takes from the other isn't offered back while it follows. Items you add later
              aren't ticked.
            </p>
            {own && <OfferPick own={own} picked={gives.items} onChange={(items) => change({ items })} />}
            <Switch label={LOGIN} checked={gives.account} onChange={(account) => change({ account })} />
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
