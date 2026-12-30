import { SHARED_TYPES, type SharedItem, type SharedType, type Sharing } from "@meatspace/shared";
import { type CSSProperties, useState } from "react";
import { errorText, putJson } from "../api";
import { ownFilesOf, useMachineNeeds, useOverview } from "../overview/overview";
import { TurnOn } from "../overview/TurnOn";
import { UseShared } from "../overview/UseShared";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { usePhone } from "../ui/phone";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { when } from "../ui/time";
import { DifferencesDialog, StillOwn } from "./DifferencesDialog";
import { Panel } from "./Panel";
import { ReviewDialog } from "./ReviewDialog";
import { SettingsHooks } from "./SettingsHooks";
import {
  type Machine,
  onMachine,
  pathsOf,
  SHARING_POLL_MS,
  typeLabel,
  typeName,
  useSharing,
  waitingItems,
} from "./sharing";
import { TakingPanels } from "./TakingPanels";
import { useTaking } from "./taking";
import { useLinkedItem } from "./useLinkedItem";
import "./sharing.css";

const REVIEW_WAITS = "anything new or changed isn't copied until you approve it.";

/** What switching review off for a type that runs code gives up. */
const UNSEEN =
  "Whatever writes these on the main machine, agents included, will then run on your other machines without you seeing it.";

const UNSEEN_TAKEN = "Whatever the Meatspace you take these from has in them will then run here without you seeing it.";

type Tick = (item: SharedItem, machine: string, on: boolean) => void;
/** Opens how a machine's own version of an item differs. */
type Compare = (item: SharedItem, machine: string) => void;

/** Admin › Sharing: what the other machines get, which of them, and what waits for review. */
export function SharingSection({ item: linkedItem }: { item?: string | undefined }) {
  const { value, error, refresh } = useSharing(SHARING_POLL_MS.page);
  const [failed, setFailed] = useState<string>();
  const [opened, setOpened] = useState<string>();
  const [reviewing, setReviewing] = useState<SharedItem>();
  const [comparing, setComparing] = useState<{ id: string; machine: string }>();
  const [unreviewing, setUnreviewing] = useState<SharedType>();
  const taking = useTaking(SHARING_POLL_MS.page);
  useLinkedItem(linkedItem, value?.items.find((i) => i.id === linkedItem)?.id, setOpened);
  if (!value) return error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />;
  const machines = value.machines.length > 0;
  if (!taking.value && !machines)
    return taking.error ? <ErrorState message={taking.error} onRetry={taking.refresh} /> : <LoadingState />;
  const linked = (taking.value?.links.length ?? 0) > 0;
  if (!machines && !linked)
    return (
      <EmptyState
        icon="server"
        label="Nothing to share with yet. Add a Meatspace client machine in Ephemeral environments, under Other machines, or a link in Links."
      />
    );
  // With no machine to send to, the choice of what's reviewed is for what's taken.
  const reviewed = machines ? value.reviewed : (taking.value?.reviewed ?? {});
  const change = (url: string, body: unknown) => {
    setFailed(undefined);
    putJson(url, body).then(refresh, (e) => setFailed(errorText(e)));
  };
  const tick: Tick = (item, machine, on) => change("/api/sharing/ticks", { id: item.id, machine, on });
  const review = (type: SharedType, on: boolean) => {
    setFailed(undefined);
    putJson("/api/sharing/review", { type, on }).then(
      () => Promise.all([refresh(), taking.refresh()]),
      (e) => setFailed(errorText(e)),
    );
  };
  const waiting = waitingItems(value);
  const item = value.items.find((i) => i.id === opened);
  const compared = value.items.find((i) => i.id === comparing?.id);
  const compare: Compare = (item, machine) => {
    // In place of the item's own dialog, on a phone.
    setOpened(undefined);
    setComparing({ id: item.id, machine });
  };
  return (
    <div className="ms-share">
      {(failed ?? error) && <ErrorState message={failed ?? error ?? ""} />}
      {waiting.length > 0 && (
        <Panel title="Waiting for your review">
          {waiting.map((i) => (
            <Row key={i.id} icons={<Icon name="eye" />} onOpen={() => setReviewing(i)}>
              {i.name}{" "}
              <span className="ms-row-detail">
                · {typeName(i.type)}, {i.waiting}
              </span>
            </Row>
          ))}
        </Panel>
      )}
      {taking.value && <TakingPanels taking={taking.value} alone={!machines} done={() => void taking.refresh()} />}
      {machines && <Machines machines={value.machines} done={refresh} />}
      {!machines && (
        <Panel title="Review changes" about={`For a type that's on, ${REVIEW_WAITS}`}>
          {SHARED_TYPES.map(({ id, label, runsCode }) => (
            <Switch
              key={id}
              label={label}
              checked={reviewed[id] ?? runsCode}
              onChange={(on) => (!on && runsCode ? setUnreviewing(id) : review(id, on))}
            />
          ))}
        </Panel>
      )}
      {machines &&
        SHARED_TYPES.map(({ id, runsCode }) => {
          const items = value.items.filter((i) => i.type === id);
          return (
            <Panel
              key={id}
              title={typeLabel(id)}
              {...(id === "hooks" && { about: "Commands Claude runs by itself, such as before it uses a tool." })}
              aside={
                <Switch
                  label="Review changes"
                  checked={value.reviewed[id] ?? runsCode}
                  onChange={(on) => (!on && runsCode ? setUnreviewing(id) : review(id, on))}
                />
              }
            >
              {items.length > 0 && (
                <Items
                  items={items}
                  machines={value.machines}
                  tick={tick}
                  open={setOpened}
                  compare={compare}
                  done={refresh}
                />
              )}
              {id === "hooks" && value.settingsHooks.length > 0 && (
                <SettingsHooks hooks={value.settingsHooks} onMoved={refresh} />
              )}
            </Panel>
          );
        })}
      {value.left.length > 0 && (
        <Panel title="Not shared">
          {value.left.map(({ path, why }) => (
            <Row key={path} icons={<Icon name="slash" />}>
              {path} <span className="ms-row-detail">· {why}</span>
            </Row>
          ))}
        </Panel>
      )}
      {item && (
        <ItemDialog
          item={item}
          machines={value.machines}
          tick={tick}
          compare={compare}
          onReview={() => {
            setOpened(undefined);
            setReviewing(item);
          }}
          onClose={() => setOpened(undefined)}
          done={refresh}
        />
      )}
      {comparing && compared && (
        <ItemDifferences
          item={compared}
          machine={comparing.machine}
          onClose={() => {
            setComparing(undefined);
            void refresh();
          }}
        />
      )}
      {reviewing && (
        <ReviewDialog
          item={reviewing}
          machines={value.machines.map((m) => m.name)}
          onClose={() => {
            setReviewing(undefined);
            void refresh();
          }}
        />
      )}
      {unreviewing && (
        <Dialog
          title={`Stop reviewing ${typeLabel(unreviewing).toLowerCase()}?`}
          narrow
          danger
          primary="Stop reviewing"
          onPrimary={() => {
            review(unreviewing, false);
            setUnreviewing(undefined);
          }}
          onClose={() => setUnreviewing(undefined)}
        >
          {machines && <p className="ms-dialog-text">{UNSEEN}</p>}
          {linked && <p className="ms-dialog-text">{UNSEEN_TAKEN}</p>}
        </Dialog>
      )}
    </div>
  );
}

/** How each machine stands, with the button that turns on what it doesn't take yet. */
function Machines({ machines, done }: { machines: Machine[]; done: () => void }) {
  return (
    <Panel title="Machines" about={`Choose below what each machine gets. With Review changes on, ${REVIEW_WAITS}`}>
      {machines.map((m) => (
        <MachineRow key={m.name} machine={m} done={done} />
      ))}
    </Panel>
  );
}

function MachineRow({ machine: m, done }: { machine: Machine; done: () => void }) {
  const { short } = useMachineNeeds(m.name);
  // What it takes next: code is refused until text is on.
  const next = m.sharedInstructions === false ? "text" : m.sharedCode === false ? "code" : undefined;
  return (
    <div>
      <Row icons={<Icon name={short ? "alert" : "server"} />}>
        {m.name} <span className="ms-row-detail">· {short ?? standing(m)}</span>
      </Row>
      {next && (
        <div className="ms-share-command">
          <p className="ms-dialog-text">
            {next === "text"
              ? `Turn on copying your instructions, skills, roles and output styles. Meatspace can then run anything on ${m.name}, through the Claude sessions there.`
              : `Turn on copying your hooks and workflows. Meatspace can then run anything on ${m.name}.`}
          </p>
          <TurnOn machine={m.name} what={next} done={done} />
        </div>
      )}
      {m.connected && m.sharedInstructions !== undefined && m.sharedCode === undefined && (
        <div className="ms-share-command">
          <p className="ms-dialog-text">Update its client, in Ephemeral environments, for hooks and workflows.</p>
        </div>
      )}
    </div>
  );
}

function standing({ connected, sharedInstructions, state }: Machine): string {
  if (!connected) return state?.at ? `away, as of ${when(state.at)}` : "away, nothing sent yet";
  if (sharedInstructions === undefined) return "its client needs an update";
  if (!sharedInstructions) return "sharing is off";
  return state?.error ? `couldn't send: ${state.error}` : "connected";
}

type ItemsProps = {
  items: SharedItem[];
  machines: Machine[];
  tick: Tick;
  open: (id: string) => void;
  compare: Compare;
  done: () => void;
};

/** The items against the machines; on a phone, each item opens to them. */
function Items({ items, machines, tick, open, compare, done }: ItemsProps) {
  const phone = usePhone();
  if (phone)
    return items.map((item) => {
      const states = machines.map((m) => onMachine(item, m));
      const bad = states.find((s) => s?.bad)?.word;
      const own = states.some((s) => s?.word === "its own") && "its own";
      // Those that have it or will: ticked, and nothing in the way.
      const on = machines.filter(
        (m, i) =>
          !item.off.includes(m.name) && !["off there", "left out", "broken", "its own"].includes(states[i]?.word ?? ""),
      ).length;
      return (
        <Row key={item.id} icons={<Icon name={bad ? "alert" : "file"} />} onOpen={() => open(item.id)}>
          {item.name}{" "}
          <span className="ms-row-detail">
            · {[item.waiting && "waiting", bad, own, `${on} of ${machines.length}`].filter(Boolean).join(", ")}
          </span>
        </Row>
      );
    });
  return (
    <div className="ms-share-matrix" style={{ "--machines": machines.length } as CSSProperties}>
      <table>
        <thead>
          <tr>
            <th />
            {machines.map((m) => (
              <th key={m.name} scope="col">
                {m.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <th scope="row">
                <button type="button" onClick={() => open(item.id)}>
                  {item.name}
                </button>
                {item.waiting && <span className="ms-row-detail"> · waiting</span>}
              </th>
              {machines.map((m) => {
                const state = onMachine(item, m);
                return (
                  <td key={m.name} title={state?.why}>
                    <div className="ms-share-cell">
                      <label>
                        <input
                          type="checkbox"
                          aria-label={`${item.name} on ${m.name}`}
                          checked={!item.off.includes(m.name)}
                          onChange={(e) => tick(item, m.name, e.currentTarget.checked)}
                        />
                        {state && <span className={state.bad ? "ms-share-bad" : "ms-row-detail"}>{state.word}</span>}
                      </label>
                      <Replace item={item} machine={m} compare={compare} done={done} />
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type ItemDialogProps = {
  item: SharedItem;
  machines: Sharing["machines"];
  tick: Tick;
  compare: Compare;
  onReview: () => void;
  onClose: () => void;
  done: () => void;
};

/** What can be done about a machine's own version of an item. */
function useOwn(item: SharedItem, machine: string) {
  const files = ownFilesOf(useOverview().value?.needs, machine);
  const here = pathsOf(item);
  const held = item.own.includes(machine);
  const take = files.take.filter(here);
  // Where one can only be replaced by the command there, that replaces every file it kept.
  const all = files.all.some((path) => here(path) && !files.take.includes(path)) ? files.all : [];
  const keep = (keep: boolean) => putJson("/api/sharing/own", { id: item.id, machine, keep });
  const kept = files.all.length ? files.all : files.take;
  return { held, take, all, kept, keep, here };
}

type ReplaceProps = { item: SharedItem; machine: Machine; compare: Compare; done: () => void };

/** The buttons by a machine that has its own version of the item: see how it differs, or have the shared one. */
function Replace({ item, machine, compare, done }: ReplaceProps) {
  const { held, take, all } = useOwn(item, machine.name);
  if (onMachine(item, machine)?.word !== "its own") return null;
  const label = "Use shared";
  const replaces = held || take.length > 0 || all.length > 0;
  const shows = machine.showsOwn && machine.connected;
  if (!replaces && !shows) return null;
  return (
    <>
      {shows && (
        <button type="button" onClick={() => compare(item, machine.name)}>
          Show differences
        </button>
      )}
      {held ? (
        // Held back by the user's choice: what lifting that takes is said in the dialog.
        <button type="button" onClick={() => compare(item, machine.name)}>
          {label}
        </button>
      ) : (
        replaces && <UseShared machine={machine.name} take={take} all={all} label={label} done={done} plain />
      )}
    </>
  );
}

/** How a machine's own version of an item differs, opened from its buttons. */
function ItemDifferences({ item, machine, onClose }: { item: SharedItem; machine: string; onClose: () => void }) {
  const { held, take, all, kept, keep, here } = useOwn(item, machine);
  const { refresh } = useOverview();
  const [lifted, setLifted] = useState(false);
  const lift = async () => {
    await keep(false);
    const overview = await refresh();
    if (!overview) throw new Error(`Couldn't check whether ${machine}'s version was replaced.`);
    const now = ownFilesOf(overview.needs, machine);
    if (![...now.take, ...now.all].some(here)) return;
    setLifted(true);
    throw new StillOwn(`${machine} still has its own version. Use shared version again to replace it.`);
  };
  return (
    <DifferencesDialog
      machine={machine}
      of={all.length ? { paths: all } : { item: item.id }}
      take={take}
      all={all}
      lift={held && !lifted ? lift : undefined}
      kept={kept}
      keep={() => keep(true)}
      onClose={onClose}
    />
  );
}

/** One item on each machine, with why where it isn't simply there. */
function ItemDialog({ item, machines, tick, compare, onReview, onClose, done }: ItemDialogProps) {
  const broken = item.type === "hooks" && machines.some((m) => onMachine(item, m)?.word === "broken");
  return (
    <Dialog title={`${typeName(item.type)} ${item.name}`} narrow onClose={onClose}>
      {item.waiting && (
        <button type="button" onClick={onReview}>
          Review what's {item.waiting}
        </button>
      )}
      {machines.map((m) => {
        const state = onMachine(item, m);
        return (
          <div key={m.name}>
            <Switch label={m.name} checked={!item.off.includes(m.name)} onChange={(on) => tick(item, m.name, on)} />
            {state && (
              <p className={state.bad ? "ms-dialog-text ms-share-bad" : "ms-dialog-text"}>
                {state.why ? `${state.word}: ${state.why}` : state.word}
              </p>
            )}
            <Replace item={item} machine={m} compare={compare} done={done} />
          </div>
        );
      })}
      {broken && (
        <p className="ms-dialog-text">
          A hook that can't run doesn't stop anything: what it should block goes through.
        </p>
      )}
    </Dialog>
  );
}
