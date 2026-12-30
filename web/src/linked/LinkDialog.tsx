import type { LinkGives, LinkInfo, MachineLevel } from "@meatspace/shared";
import { useState } from "react";
import { ToCopy } from "../admin/MachineStatus";
import { useTaking } from "../admin/taking";
import { errorText } from "../api";
import type { Spaces } from "../spaces/spaces";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { RadioOptions, Switch, TextField } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { approveLink, changeLink, removeLink } from "./linked";
import { OfferPick } from "./OfferPick";
import { SpacePick } from "./SpacePick";

const LEVELS: { value: MachineLevel; label: string }[] = [
  { value: "isolated", label: "Isolated" },
  { value: "replies-only", label: "Replies only" },
  { value: "chat-only", label: "Chat only" },
  { value: "full", label: "Full access" },
];

/** What's asked about before it's given. */
const ASKS = {
  user: {
    title: (name: string) => `Let ${name} write here as you?`,
    primary: "Let it write as you",
    text: "Whoever controls that Meatspace can write to every space here as you, and so get commands run on this machine.",
  },
  full: {
    title: (name: string) => `Give ${name} full access?`,
    primary: "Give full access",
    text: "What its agents write will count like an agent's here, so it can get commands run on this machine.",
  },
  account: {
    title: (name: string) => `Lend ${name} your Claude login?`,
    primary: "Lend it",
    text: "Whoever controls that machine can use your Claude account while it has the login, which lasts some hours.",
  },
};

/** What it takes, in one command or code, for the other end to be let in; only until it has been. */
function Setup({ link }: { link: LinkInfo }) {
  if (link.joined) return null;
  if (link.key) return <ToCopy label="Key for Add link on the other Meatspace" text={link.key} />;
  if (link.line) return <ToCopy label="Line for ~/.ssh/authorized_keys on this machine" text={link.line} />;
  return null;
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
  if (!link.on) return null;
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
  const line = link.kind === "accept" ? " Take its line out of ~/.ssh/authorized_keys." : "";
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
        <Setup link={link} />
        <TextField label="Name" required value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <Switch label="On" checked={on} onChange={setOn} />
        {itAsks && (
          <Switch label="See and chat with spaces here" checked={gives.user} onChange={(user) => change({ user })} />
        )}
        <RadioOptions
          label="What its agents can do"
          options={LEVELS}
          value={gives.level}
          onChange={(level) => change({ level: level as MachineLevel })}
          stacked
        />
        {(gives.level === "chat-only" || gives.level === "full") && (
          <fieldset className="ms-field ms-linked-spaces">
            <legend>Spaces its agents can message</legend>
            <SpacePick data={data} spaces={gives.spaces} onChange={(spaces) => change({ spaces })} />
          </fieldset>
        )}
        {itAsks && (
          <fieldset className="ms-field ms-linked-spaces">
            <legend>What it can take</legend>
            {own && <OfferPick own={own} picked={gives.items} onChange={(items) => change({ items })} />}
            <Switch
              label="This machine's Claude login"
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
          <p className="ms-dialog-text">{ASKS[confirming[0]].text} Only do this if you trust it completely.</p>
        </Dialog>
      )}
      {removing && (
        <RemoveLink link={link} onRemove={() => removeLink(link.id).then(onClose)} onClose={() => setRemoving(false)} />
      )}
    </>
  );
}
