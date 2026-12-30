import { SHARED_TYPES, type TakenItem, type Taking } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { errorText } from "../api";
import { Switch } from "../ui/Field";
import { EmptyState, ErrorState } from "../ui/StatePatterns";
import { TickAll } from "../ui/TickAll";
import { ToCopy } from "./MachineStatus";
import { Panel } from "./Panel";
import { ContentDialog } from "./ReviewDialog";
import { typeName } from "./sharing";
import { approveTaken, leaveItem, takeAccount, takeItems, takenUrl } from "./taking";

type Link = Taking["links"][number];

/** How a taken item stands, where that isn't simply taken. */
const STANDS: Partial<Record<TakenItem["state"], string>> = {
  yours: "changed here",
  kept: "no longer offered",
};

const waits = ({ waiting, replaces }: TakenItem) => (replaces ? "replaces yours" : waiting);

/** What a kind's box covers: not what's taken from another link, which only its own row moves here. */
const ownOf = (items: TakenItem[]) => items.filter((i) => !i.from);

/** Takes what's only offered of a kind, or leaves all that's taken of it. */
async function takeKind(link: string, items: TakenItem[], on: boolean) {
  const changed = items.filter((i) => (i.state === "offered") === on).map((i) => i.id);
  if (on) {
    if (changed.length) await takeItems(link, changed);
  } else for (const id of changed) await leaveItem(id);
}

const clientWords = ({ sharing, accounts }: NonNullable<Taking["client"]>) =>
  [sharing && "shared-instructions off", accounts && "claude-accounts off"].flatMap((c) =>
    c ? [`meatspace-client ${c}`] : [],
  );

type Props = { taking: Taking; alone: boolean; done: () => void };

/** What each linked Meatspace offers this one, to take or leave, and its Claude login. */
export function TakingPanels({ taking, alone, done }: Props) {
  const [failed, setFailed] = useState<string>();
  const [reviewing, setReviewing] = useState<{ link: Link; item: TakenItem }>();
  const act = (doing: Promise<unknown>) => {
    setFailed(undefined);
    return doing.then(done, (e) => {
      setFailed(errorText(e));
      done();
    });
  };
  const shown = taking.links.filter((l) => l.items.length || l.lends || l.account || l.error);
  return (
    <>
      {failed && <ErrorState message={failed} />}
      {taking.client && shown.length > 0 && (
        <>
          <ErrorState message="The client here still accepts another Meatspace's settings" />
          <ToCopy label="Run on this machine" text={clientWords(taking.client).join(" && ")} />
        </>
      )}
      {alone && !shown.length && <EmptyState icon="globe" label="Nothing offered by a linked Meatspace yet" />}
      {shown.map((link) => (
        <Panel
          key={link.id}
          title={`Take from ${link.name}`}
          about="Tick what to copy here. A copy follows theirs until you change it here."
        >
          {!link.reachable && <p className="ms-dialog-text">Not connected</p>}
          {link.error && <ErrorState message={link.error} />}
          {(link.lends || link.account) && (
            <Switch
              label="Use its Claude login on this machine"
              checked={link.account}
              onChange={(on) => act(takeAccount(on ? link.id : null))}
            />
          )}
          {link.accountError && <ErrorState message={`Its Claude login: ${link.accountError}`} />}
          {SHARED_TYPES.map(({ id, label }) => {
            const items = link.items.filter((i) => i.type === id);
            if (!items.length) return null;
            return (
              <Kind key={id} label={label} items={items} onTake={(on) => act(takeKind(link.id, ownOf(items), on))}>
                {items.map((item) => (
                  <ItemRow
                    key={item.id}
                    item={item}
                    onTake={(on) => act(on ? takeItems(link.id, [item.id]) : leaveItem(item.id))}
                    onAgain={() => act(takeItems(link.id, [item.id]))}
                    onReview={() => setReviewing({ link, item })}
                  />
                ))}
              </Kind>
            );
          })}
        </Panel>
      ))}
      {reviewing && (
        <ContentDialog
          title={`${typeName(reviewing.item.type)} ${reviewing.item.name}: ${waits(reviewing.item)}`}
          url={takenUrl(reviewing.item.id)}
          approve={(hash) => approveTaken(reviewing.item.id, hash)}
          removal={reviewing.item.waiting === "removed"}
          replaces={reviewing.item.replaces}
          note={
            reviewing.item.waiting === "removed"
              ? `${reviewing.link.name} no longer has it. It stays here until you approve.`
              : `From ${reviewing.link.name}`
          }
          onClose={() => {
            setReviewing(undefined);
            done();
          }}
        />
      )}
    </>
  );
}

type KindProps = { label: string; items: TakenItem[]; onTake: (on: boolean) => Promise<void>; children: ReactNode };

/** A kind's items under the box that ticks them all. */
function Kind({ label, items, onTake, children }: KindProps) {
  const [busy, setBusy] = useState(false);
  const own = ownOf(items);
  const ticked = own.filter((i) => i.state !== "offered").length;
  const take = (on: boolean) => {
    setBusy(true);
    void onTake(on).finally(() => setBusy(false));
  };
  return (
    <div className="ms-share-kind">
      <TickAll
        className="ms-share-taken"
        label={`All ${label.toLowerCase()}`}
        ticked={ticked}
        of={own.length}
        disabled={busy || !own.length}
        onChange={take}
      >
        <span>
          {label}{" "}
          <span className="ms-row-detail">
            {ticked} of {own.length}
          </span>
        </span>
      </TickAll>
      {children}
    </div>
  );
}

type RowProps = { item: TakenItem; onTake: (on: boolean) => void; onAgain: () => void; onReview: () => void };

function ItemRow({ item, onTake, onAgain, onReview }: RowProps) {
  const taken = item.state !== "offered";
  return (
    <div className="ms-share-taken">
      <label>
        <input type="checkbox" checked={taken} onChange={(e) => onTake(e.currentTarget.checked)} />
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
