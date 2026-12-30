import { SHARED_TYPES, type TakenItem, type Taking } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { Switch } from "../ui/Field";
import { EmptyState, ErrorState } from "../ui/StatePatterns";
import { ToCopy } from "./MachineStatus";
import { Panel } from "./Panel";
import { ContentDialog } from "./ReviewDialog";
import { typeName } from "./sharing";
import { approveTaken, leaveItem, takeAccount, takeItem, takenUrl } from "./taking";

type Link = Taking["links"][number];

/** How a taken item stands, where that isn't simply taken. */
const STANDS: Partial<Record<TakenItem["state"], string>> = {
  yours: "changed here",
  kept: "no longer offered",
};

const waits = ({ waiting, replaces }: TakenItem) => (replaces ? "replaces yours" : waiting);

const byType = (items: TakenItem[]) => {
  const order = SHARED_TYPES.map((t) => t.id);
  return [...items].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
};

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
    doing.then(done, (e) => {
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
        <Panel key={link.id} title={`Take from ${link.name}`}>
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
          {byType(link.items).map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              onTake={(on) => act(on ? takeItem(link.id, item.id) : leaveItem(item.id))}
              onAgain={() => act(takeItem(link.id, item.id))}
              onReview={() => setReviewing({ link, item })}
            />
          ))}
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
            {[typeName(item.type), STANDS[item.state] ?? waits(item), item.from && `taken from ${item.from}`]
              .filter(Boolean)
              .join(" · ")}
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
