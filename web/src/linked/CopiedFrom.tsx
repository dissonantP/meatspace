import { type LinkInfo, SHARED_TYPES, type TakenItem } from "@meatspace/shared";
import { useState } from "react";
import { CopyType } from "../admin/CopyType";
import { forYourOk, takenTally } from "../admin/copied";
import { Panel } from "../admin/Panel";
import { TakenDialog, waits } from "../admin/ReviewDialog";
import { SHARING_POLL_MS } from "../admin/sharing";
import { leaveItem, takeAccount, takeItems, useTaking } from "../admin/taking";
import { errorText } from "../api";
import { Switch } from "../ui/Field";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import "../admin/sharing.css";

/** How a taken item stands, where that isn't simply taken. */
const STANDS: Partial<Record<TakenItem["state"], string>> = {
  yours: "changed here",
  kept: "no longer offered",
};

/** What a type's box covers: not what's taken from another link, which only its own row moves here. */
const ownOf = (items: TakenItem[]) => items.filter((i) => !i.from);
const isTaken = (i: TakenItem) => i.state !== "offered";

/** Takes what of a type is picked and only offered, and leaves what's taken and no longer picked. */
async function takeType(link: string, items: TakenItem[], picked: string[]) {
  const changed = items.filter((i) => isTaken(i) !== picked.includes(i.id));
  const take = changed.filter((i) => !isTaken(i)).map((i) => i.id);
  if (take.length) await takeItems(link, take);
  for (const { id } of changed.filter(isTaken)) await leaveItem(id);
}

/** What of a type needs looking at, as it's closed to begin with. */
const notes = (items: TakenItem[]) => {
  const { waiting } = takenTally(items);
  const others = (
    [
      [items.filter((i) => i.state === "yours").length, "changed here", "changed here"],
      [items.filter((i) => i.state === "kept").length, "no longer offered", "no longer offered"],
      [items.filter((i) => i.problem).length, "with a problem", "with a problem"],
    ] as const
  ).flatMap(([n, one, many]) => (n ? [`${n} ${n === 1 ? one : many}`] : []));
  return [...(waiting ? [forYourOk(waiting)] : []), ...others];
};

/** "2 of 7 copied". */
const copied = (items: TakenItem[]) => {
  const { has, of } = takenTally(items);
  return `${has} of ${of} copied`;
};

/** A link's page: what it offers this Meatspace, to take or leave, and its Claude login. Each acts at once. */
export function CopiedFrom({ link: { id, name, kind } }: { link: LinkInfo }) {
  const { value, error, refresh } = useTaking(SHARING_POLL_MS.page);
  const [failed, setFailed] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState<TakenItem>();
  const act = (doing: Promise<unknown>) => {
    setFailed(undefined);
    setBusy(true);
    void doing
      .catch((e) => setFailed(errorText(e)))
      .then(() => refresh())
      .then(() => setBusy(false));
  };
  const title = `Copied from ${name}`;
  const link = value?.links.find((l) => l.id === id);
  if (!value)
    return <Panel title={title}>{error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />}</Panel>;
  const items = link?.items ?? [];
  const { waiting } = takenTally(items);
  // One made to a machine has nothing of its own to give, as a rule.
  if (kind === "client" && !items.length && !link?.lends && !link?.account) return null;
  return (
    <Panel
      title={title}
      about="Tick what to copy here; a tick takes effect at once. A copy follows theirs until you change it here."
    >
      {(failed ?? error) && <ErrorState message={failed ?? error ?? ""} />}
      {items.length ? (
        <p className="ms-copied-line">{[copied(items), ...(waiting ? [forYourOk(waiting)] : [])].join(" · ")}</p>
      ) : (
        <p className="ms-dialog-text">Nothing offered by {name} yet.</p>
      )}
      {link && !link.reachable && <p className="ms-dialog-text">Not connected</p>}
      {link?.error && <ErrorState message={link.error} />}
      {link && (link.lends || link.account) && (
        <Switch
          label="Use its Claude login on this machine"
          checked={link.account}
          onChange={(on) => act(takeAccount(on ? link.id : null))}
        />
      )}
      {link?.accountError && <ErrorState message={`Its Claude login: ${link.accountError}`} />}
      {SHARED_TYPES.map(({ id: type, label }) => {
        const of = items.filter((i) => i.type === type);
        if (!of.length) return null;
        const mine = ownOf(of);
        return (
          <CopyType
            key={type}
            label={label}
            all={mine.map((i) => i.id)}
            picked={mine.filter(isTaken).map((i) => i.id)}
            count={[copied(of), ...notes(of)].join(" · ")}
            reveal
            disabled={busy || !mine.length}
            onPick={(picked) => act(takeType(id, mine, picked))}
          >
            {of.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                disabled={busy}
                onTake={(on) => act(on ? takeItems(id, [item.id]) : leaveItem(item.id))}
                onAgain={() => act(takeItems(id, [item.id]))}
                onReview={() => setReviewing(item)}
              />
            ))}
          </CopyType>
        );
      })}
      {reviewing && (
        <TakenDialog
          item={reviewing}
          link={name}
          onClose={() => {
            setReviewing(undefined);
            void refresh();
          }}
        />
      )}
    </Panel>
  );
}

type RowProps = {
  item: TakenItem;
  disabled: boolean;
  onTake: (on: boolean) => void;
  onAgain: () => void;
  onReview: () => void;
};

function ItemRow({ item, disabled, onTake, onAgain, onReview }: RowProps) {
  return (
    <div className="ms-copy-item">
      <label>
        <input
          type="checkbox"
          checked={isTaken(item)}
          disabled={disabled}
          onChange={(e) => onTake(e.currentTarget.checked)}
        />
        <span>
          {item.name}{" "}
          <span className="ms-row-detail">
            {[STANDS[item.state] ?? waits(item), item.from && `taken from ${item.from}`].filter(Boolean).join(" · ")}
          </span>
          {item.problem && <span className="ms-share-bad"> · {item.problem}</span>}
        </span>
      </label>
      {item.state === "waiting" && (
        <button type="button" onClick={onReview}>
          Review
        </button>
      )}
      {item.state === "yours" && (
        <button type="button" onClick={onAgain}>
          Take theirs again
        </button>
      )}
    </div>
  );
}
