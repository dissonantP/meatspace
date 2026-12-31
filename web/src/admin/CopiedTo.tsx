import { SHARED_TYPES, type SharedItem } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { errorText, putJson } from "../api";
import { ownFilesOf, useOverview } from "../overview/overview";
import { TurnOn } from "../overview/TurnOn";
import { UseShared } from "../overview/UseShared";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { CopyType } from "./CopyType";
import { copiedCount, headline, sendFailure, standing, tally } from "./copied";
import { DifferencesDialog, StillOwn } from "./DifferencesDialog";
import { Panel } from "./Panel";
import { ReviewDialog } from "./ReviewDialog";
import { type Machine, onMachine, pathsOf, SHARING_POLL_MS, useSharing } from "./sharing";
import "./sharing.css";

/** Opens how the machine's own version of an item differs. */
type Compare = (item: SharedItem) => void;

type Props = {
  name: string;
  /** The item an address names, shown within its type. */
  part?: string | undefined;
};

/** A machine's page: what of this Meatspace's instructions, skills and the rest it has, with what it's to get. */
export function CopiedTo({ name, part }: Props) {
  const { value, error, refresh } = useSharing(SHARING_POLL_MS.page);
  const [failed, setFailed] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState<SharedItem>();
  const [comparing, setComparing] = useState<string>();
  const machine = value?.machines.find((m) => m.name === name);
  const title = `Copied to ${name}`;
  if (!value || !machine)
    return <Panel title={title}>{error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />}</Panel>;
  const items = value.items;
  const all = tally(items, machine);
  const failure = sendFailure(machine);
  const notes = [...standing(machine).filter((n) => n !== failure), ...all.notes];
  // One at a time: each is saved, and sent, on its own.
  const tick = async (of: readonly SharedItem[], picked: readonly string[]) => {
    setFailed(undefined);
    setBusy(true);
    try {
      for (const { id, off } of of) {
        const on = picked.includes(id);
        if (off.includes(name) === on) await putJson("/api/sharing/ticks", { id, machine: name, on });
      }
    } catch (e) {
      setFailed(errorText(e));
    }
    await refresh();
    setBusy(false);
  };
  const reviews = SHARED_TYPES.some((t) => value.reviewed[t.id] ?? t.runsCode);
  const compared = items.find((i) => i.id === comparing);
  return (
    <>
      <Panel
        title={title}
        about={reviews ? "What needs your OK isn't copied until you approve it on the Overview." : undefined}
      >
        {(failed ?? error) && <ErrorState message={failed ?? error ?? ""} />}
        <p className="ms-copied-line">{headline(items, machine)}</p>
        {failure && <ErrorState message={failure} />}
        {notes.length > 0 && <p className="ms-dialog-text">{notes.join(" · ")}</p>}
        <Setup machine={machine} done={() => void refresh()} />
        {items.length > 0 && (
          <p className="ms-dialog-text">Tick what {name} should have; the counts show what's on it now.</p>
        )}
        {SHARED_TYPES.map(({ id: type, label }) => {
          const of = items.filter((i) => i.type === type);
          if (!of.length) return null;
          return (
            <CopyType
              key={type}
              label={label}
              all={of.map((i) => i.id)}
              picked={of.filter((i) => !i.off.includes(name)).map((i) => i.id)}
              count={[copiedCount(of, machine), ...tally(of, machine).notes].join(" · ")}
              disabled={busy}
              onPick={(picked) => void tick(of, picked)}
              open={of.some((i) => i.id === part)}
            >
              {type === "hooks" && (
                <p className="ms-dialog-text">Commands Claude runs by itself, such as before it uses a tool.</p>
              )}
              {of.map((item) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  machine={machine}
                  linked={item.id === part}
                  disabled={busy}
                  onTick={(on) => void tick([item], on ? [item.id] : [])}
                  onReview={() => setReviewing(item)}
                  compare={() => setComparing(item.id)}
                  done={() => void refresh()}
                />
              ))}
            </CopyType>
          );
        })}
        {items.length === 0 && <p className="ms-dialog-text">There's nothing to copy yet.</p>}
      </Panel>
      {compared && (
        <ItemDifferences
          item={compared}
          machine={name}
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
    </>
  );
}

/** What the machine doesn't take yet, with the button that turns it on, and why it couldn't be sent. */
function Setup({ machine: m, done }: { machine: Machine; done: () => void }) {
  // What it takes next: code is refused until text is on.
  const next = m.sharedInstructions === false ? "text" : m.sharedCode === false ? "code" : undefined;
  return (
    <>
      {next && (
        <div className="ms-share-command">
          <p className="ms-dialog-text">
            {next === "text"
              ? `Turn on copying your instructions, skills, roles and output styles. Hooks and workflows stay off until you turn them on too. Meatspace can then run anything on ${m.name}, through the Claude sessions there.`
              : `Turn on copying your hooks and workflows. Meatspace can then run anything on ${m.name}.`}
          </p>
          <TurnOn machine={m.name} what={next} done={done} />
        </div>
      )}
      {m.connected && m.sharedInstructions !== undefined && m.sharedCode === undefined && (
        <p className="ms-dialog-text">Update its client, under Settings on this page, for hooks and workflows.</p>
      )}
    </>
  );
}

type RowProps = {
  item: SharedItem;
  machine: Machine;
  linked: boolean;
  disabled: boolean;
  onTick: (on: boolean) => void;
  onReview: () => void;
  compare: Compare;
  done: () => void;
};

/** One item: its box, how it is there where that isn't simply "copied", and what can be done about it. */
function ItemRow({ item, machine, linked, disabled, onTick, onReview, compare, done }: RowProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Its type opens first.
    if (linked) requestAnimationFrame(() => ref.current?.scrollIntoView({ block: "center" }));
  }, [linked]);
  const state = onMachine(item, machine);
  const said = [item.waiting && "waits for your OK", state?.word].filter(Boolean).join(" · ");
  // Ticked, but it doesn't work there: the box shows a dash, and a click unticks it as any other.
  const blocked = state?.word === "held back" || state?.word === "broken";
  return (
    <div ref={ref} className="ms-copy-item" data-linked={linked || undefined} data-blocked={blocked || undefined}>
      <label>
        <input
          type="checkbox"
          checked={!item.off.includes(machine.name)}
          ref={(box) => {
            if (box) box.indeterminate = blocked;
          }}
          disabled={disabled}
          onChange={(e) => onTick(e.currentTarget.checked)}
        />
        <span>
          {item.name} {said && <span className={state?.bad ? "ms-share-bad" : "ms-row-detail"}>{said}</span>}
        </span>
      </label>
      {item.waiting && (
        <button type="button" onClick={onReview}>
          Review
        </button>
      )}
      <Replace item={item} machine={machine} compare={compare} done={done} />
      {state?.why && state.word !== "keeps its own" && (
        <p className={state.bad ? "ms-share-bad" : "ms-row-detail"}>{state.why}</p>
      )}
      {state?.word === "broken" && item.type === "hooks" && (
        <p className="ms-row-detail">A hook that can't run doesn't stop anything: what it should block goes through.</p>
      )}
    </div>
  );
}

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
  if (onMachine(item, machine)?.word !== "keeps its own") return null;
  const label = "Use shared";
  const replaces = held || take.length > 0 || all.length > 0;
  const shows = machine.showsOwn && machine.connected;
  if (!replaces && !shows) return null;
  return (
    <>
      {shows && (
        <button type="button" onClick={() => compare(item)}>
          Show differences
        </button>
      )}
      {held ? (
        // Held back by the user's choice: what lifting that takes is said in the dialog.
        <button type="button" onClick={() => compare(item)}>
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
