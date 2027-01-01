import type {
  HandoverGrant,
  HandoverName,
  HandoverPicked,
  HandoverScope,
  LinkInfo,
  MachineLevel,
} from "@meatspace/shared";
import { HOME_SPACE_ID } from "@meatspace/shared";
import { useEffect, useState } from "react";
import { Panel } from "../admin/Panel";
import { errorText } from "../api";
import { navigate } from "../route";
import { type Spaces, spaceOptions } from "../spaces/spaces";
import { Dialog } from "../ui/Dialog";
import { RadioOptions, Select, Switch } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { handedText, removeLabel } from "./HandedStatus";
import {
  cancelOffer,
  closeTerminals,
  giveUpTaking,
  offerSpaces,
  pick,
  someNames,
  takeOver,
  useHandover,
  useOffer,
} from "./handover";
import { RemoveOld } from "./RemoveOld";
import "./handover.css";

const names = (spaces: readonly { name: string }[]) => spaces.map((s) => s.name).join(", ");
const counted = (n: number) => (n === 1 ? "1 space" : `${n} spaces`);

const LEVELS: Record<MachineLevel, string> = {
  isolated: "Isolated",
  "replies-only": "Replies only",
  "chat-only": "Chat only",
  full: "Full access",
};

type Offered = { id: string; name: string; parent?: string | undefined };

type Run = { space: string; what: string; text: string };

/** The same text in several spaces shows once, with whose it is unless it's everyone's. */
function Same({ runs, all, plain }: { runs: readonly Run[]; all: number; plain?: boolean }) {
  const same = [...new Map(runs.map((r) => [`${r.what}\n${r.text}`, r])).values()].map((r) => ({
    ...r,
    spaces: runs.filter((o) => o.what === r.what && o.text === r.text).map((o) => o.space),
  }));
  return same.map(({ what, text, spaces }) => (
    <div key={`${what} ${text}`}>
      <span>
        {spaces.length === 1 ? spaces[0] : counted(spaces.length)}
        {!plain && ` · ${what}`}
      </span>
      {spaces.length > 1 && spaces.length < all && <div className="ms-handover-muted">{spaces.join(", ")}</div>}
      {plain ? <code>{text}</code> : <pre>{text}</pre>}
    </div>
  ));
}

/** What's to be read before it's trusted first; where each works after it. */
function Runs({ runs, all }: { runs: readonly Run[]; all: number }) {
  const settings = runs.filter((r) => r.what === "Settings");
  const rest = runs.filter((r) => r.what !== "Settings");
  return (
    <>
      {rest.length > 0 && (
        <section className="ms-handover-runs" aria-label="Prompts and commands">
          <h3>Prompts and commands</h3>
          <Same runs={rest} all={all} />
        </section>
      )}
      {settings.length > 0 && (
        <section className="ms-handover-runs" aria-label="Folders and settings">
          <h3>Folders and settings</h3>
          <Same runs={settings} all={all} plain />
        </section>
      )}
    </>
  );
}

/** The offered spaces, each under the one it's under. */
function Tree({ spaces, under }: { spaces: readonly Offered[]; under?: string | undefined }) {
  const here = spaces.filter((s) => s.parent === under);
  return here.length ? (
    <ul className="ms-handover-tree">
      {here.map((s) => (
        <li key={s.id}>
          {s.name}
          <Tree spaces={spaces} under={s.id} />
        </li>
      ))}
    </ul>
  ) : null;
}

/** "2 terminals are open in Shop", one entry of `spaces` for each terminal. */
function openTerminals(spaces: readonly HandoverName[]) {
  const where = someNames([...new Map(spaces.map((s) => [s.id, s])).values()]);
  return spaces.length === 1 ? `A terminal is open in ${where}` : `${spaces.length} terminals are open in ${where}`;
}

/** What this Meatspace hands to the other end of the link: offering, and how each offer stands. */
function Give({ link, data }: { link: LinkInfo; data: Spaces }) {
  const { value, refresh } = useHandover();
  const [space, setSpace] = useState("");
  const [scope, setScope] = useState<HandoverScope>("below");
  const [picked, setPicked] = useState<HandoverPicked>();
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState<HandoverGrant>();
  const [error, setError] = useState<string>();
  const grants = value?.grants.filter((g) => g.link === link.id) ?? [];
  const open = grants.some((g) => g.state === "offered" || g.state === "frozen");
  useEffect(() => {
    setPicked(undefined);
    if (!space) return;
    let current = true;
    pick({ space, scope }).then(
      (p) => current && setPicked(p),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [space, scope]);
  const act = (done: Promise<unknown>) => {
    setError(undefined);
    done.then(refresh).catch((e) => setError(errorText(e)));
  };
  return (
    <Panel
      title={`Hand spaces to ${link.name}`}
      about={`${link.name} runs these from then on. Their files stay on their machine.`}
    >
      <div className="ms-page-settings">
        {grants.map((g) => (
          <div key={g.id} className="ms-handover-row">
            <div>
              <div>{handedText(g)}</div>
              <div className="ms-handover-muted">
                {counted(g.spaces.length)}: {someNames(g.spaces)}
              </div>
              {g.state === "offered" && !g.terminals?.length && (
                <div className="ms-handover-muted">Take it over in {link.name}'s Admin › Links</div>
              )}
              {!!g.terminals?.length && (
                <div role="status" className="ms-handover-blocked">
                  {openTerminals(g.terminals)}, so {link.name} can't take the spaces. Closing{" "}
                  {g.terminals.length === 1 ? "it" : "them"} ends whatever runs there.
                </div>
              )}
            </div>
            {!!g.terminals?.length && (
              <button type="button" className="primary" onClick={() => act(closeTerminals(g.id))}>
                {g.terminals.length === 1 ? "Close terminal" : "Close terminals"}
              </button>
            )}
            {(g.state === "offered" || g.state === "frozen") && (
              <button type="button" onClick={() => act(cancelOffer(g.id))}>
                Cancel offer
              </button>
            )}
            {g.state === "done" && (
              <button type="button" onClick={() => setRemoving(g)}>
                {removeLabel(g)}
              </button>
            )}
          </div>
        ))}
        {!open && (
          <>
            <Select
              label="Space"
              options={[
                { value: "", label: "None", apart: true },
                ...spaceOptions(data).filter((o) => o.value !== HOME_SPACE_ID),
              ]}
              value={space}
              onChange={setSpace}
            />
            {space && (
              <RadioOptions
                label="Include"
                options={[
                  { value: "below", label: "This space and those below it" },
                  { value: "machine", label: "Every space on its machine" },
                ]}
                value={scope}
                onChange={(v) => setScope(v as HandoverScope)}
                stacked
              />
            )}
            {picked && <p className="ms-dialog-text">{names(picked.spaces)}</p>}
            {picked?.problems.map((p) => (
              <ErrorState key={p} message={p} />
            ))}
            {picked && (
              <button
                type="button"
                className="primary ms-handover-action"
                disabled={picked.problems.length > 0}
                // Looked at again, as a terminal may have opened or ended since it was picked.
                onClick={() =>
                  pick({ space, scope }).then(
                    (p) => {
                      setPicked(p);
                      setAsking(p.problems.length === 0);
                    },
                    (e) => setError(errorText(e)),
                  )
                }
              >
                Offer
              </button>
            )}
          </>
        )}
        {error && <ErrorState message={error} />}
      </div>
      {asking && picked && (
        <Dialog
          title={`Offer ${counted(picked.spaces.length)} to ${link.name}?`}
          narrow
          primary={
            picked.terminals.length
              ? `Close ${picked.terminals.length === 1 ? "terminal" : "terminals"} and offer`
              : "Offer"
          }
          onPrimary={() => {
            setAsking(false);
            setSpace("");
            const close = picked.terminals.length > 0;
            act(offerSpaces({ link: link.id, space, scope, ...(close && { closeTerminals: true }) }));
          }}
          onClose={() => setAsking(false)}
        >
          <p className="ms-dialog-text">
            {someNames(picked.spaces)}. When {link.name} takes them, their agents and schedules stop here and the spaces
            become read-only. {link.name} gets copies of the workflows and roles they use. This can't be undone. The
            offer lasts an hour.
          </p>
          {picked.terminals.length > 0 && (
            <p className="ms-dialog-text">
              {openTerminals(picked.terminals)}. Offering closes {picked.terminals.length === 1 ? "it" : "them"}, which
              ends whatever runs there.
            </p>
          )}
        </Dialog>
      )}
      {removing && (
        <RemoveOld
          grant={removing}
          onClose={() => setRemoving(undefined)}
          onRemoved={() => {
            setRemoving(undefined);
            void refresh();
          }}
        />
      )}
    </Panel>
  );
}

/** What's offered to this Meatspace over the link, with what taking it means, and taking it. */
function Take({ link, data }: { link: LinkInfo; data: Spaces }) {
  const status = useHandover();
  const offer = useOffer(link.id);
  const [under, setUnder] = useState<string>(HOME_SPACE_ID);
  const [show, setShow] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [givingUp, setGivingUp] = useState(false);
  const taking = status.value?.taking?.link === link.id ? status.value.taking : undefined;
  // Out of reach it offers nothing, but how a hand-over stands still shows.
  const offered = taking?.state === "waiting" || !link.reachable ? undefined : offer.offer;
  const unasked = link.reachable ? offer.error : undefined;
  if (!offered && !taking && !unasked) return null;
  const top = taking?.spaces[0];
  const shared = link.gives.spaces === "all";
  const take = () => {
    if (!offered) return;
    setAsking(false);
    setBusy(true);
    setError(undefined);
    const { grant, seen } = offered;
    takeOver({ link: link.id, grant, seen, under, ...(show && !shared && { show }) })
      .catch((e) => setError(errorText(e)))
      .finally(() => {
        setBusy(false);
        void status.refresh();
        void offer.refresh();
      });
  };
  const giveUp = () => {
    setGivingUp(false);
    setError(undefined);
    giveUpTaking()
      .catch((e) => setError(errorText(e)))
      .finally(() => void status.refresh());
  };
  return (
    <Panel
      title={`Take spaces from ${link.name}`}
      about={offered && `${link.name} is offering these. Once taken, they run from here.`}
    >
      <div className="ms-page-settings">
        {taking && (
          <div className="ms-handover-row">
            <div role="status">
              <div>{taking.state === "done" ? "Taken over" : "Not finished, retrying"}</div>
              <div className="ms-handover-muted">{someNames(taking.spaces)}</div>
              {taking.notes?.map((n) => (
                <div key={n} className="ms-handover-muted">
                  {n}
                </div>
              ))}
            </div>
            {taking.givable && taking.error && (
              <button type="button" onClick={() => setGivingUp(true)}>
                Give up
              </button>
            )}
            {taking.state === "done" && top && data.space(top.id) && (
              <button type="button" onClick={() => navigate({ view: "space", space: top.id })}>
                Open {top.name}
              </button>
            )}
          </div>
        )}
        {taking?.state === "waiting" && taking.error && <ErrorState message={taking.error} />}
        {offered && (
          <>
            <Tree spaces={offered.spaces} />
            <Runs runs={offered.runs} all={offered.spaces.length} />
            {offered.notes.length > 0 && (
              <ul className="ms-handover-notes">
                {offered.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
            <Select label="Put them under" options={spaceOptions(data)} value={under} onChange={setUnder} />
            {!shared && <Switch label={`Also show them to ${link.name}`} checked={show} onChange={setShow} />}
            <p className="ms-dialog-text">
              {shared || show
                ? `Over this link, ${link.name}'s level in these will be “${LEVELS[link.gives.level]}”. Change it`
                : `This link won't show these to ${link.name}. Change what it shows`}{" "}
              in Settings, above.
            </p>
            {offered.blockers.map((b) => (
              <ErrorState key={b} message={b} />
            ))}
            <button
              type="button"
              className="primary ms-handover-action"
              disabled={busy || offered.blockers.length > 0}
              onClick={() => setAsking(true)}
            >
              {busy ? "Taking over…" : "Take over"}
            </button>
          </>
        )}
        {(error ?? unasked) && <ErrorState message={error ?? (unasked as string)} />}
        {(unasked || (offered && offered.blockers.length > 0)) && (
          <button type="button" className="ms-handover-action" onClick={() => void offer.refresh()}>
            Check again
          </button>
        )}
      </div>
      {asking && offered && (
        <Dialog
          title={`Take ${counted(offered.spaces.length)} from ${link.name}?`}
          narrow
          primary="Take over"
          onPrimary={take}
          onClose={() => setAsking(false)}
        >
          <p className="ms-dialog-text">
            {someNames(offered.spaces)}. Their agents, role prompts, workflows and schedules then run here. Workflows
            that could run there run here without being saved again, so read them first. Only do this if you trust{" "}
            {link.name} completely.
          </p>
        </Dialog>
      )}
      {givingUp && taking && (
        <Dialog
          title="Give up taking these?"
          narrow
          primary="Give up"
          danger
          onPrimary={giveUp}
          onClose={() => setGivingUp(false)}
        >
          <p className="ms-dialog-text">
            They won't be taken over here. If {link.name} had already handed them over, they stay read-only there for
            good and run nowhere; what was fetched is kept in a file in this Meatspace's data folder.
          </p>
        </Dialog>
      )}
    </Panel>
  );
}

/** On a link with a key of its own: handing spaces over it, either way. */
export const HandoverPanels = ({ link, data }: { link: LinkInfo; data: Spaces }) => (
  <>
    <Give link={link} data={data} />
    <Take link={link} data={data} />
  </>
);
