import { SHARED_TYPES, type SharedItem, type SharedType, type Sharing } from "@meatspace/shared";
import { type CSSProperties, useState } from "react";
import { errorText, putJson } from "../api";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { usePhone } from "../ui/phone";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { when } from "../ui/time";
import { CLIENT, ToCopy } from "./MachineStatus";
import { Panel } from "./Panel";
import { ReviewDialog } from "./ReviewDialog";
import { SettingsHooks } from "./SettingsHooks";
import { type Machine, onMachine, SHARING_POLL_MS, typeLabel, typeName, useSharing, waitingItems } from "./sharing";
import "./sharing.css";

/** What switching review off for a type that runs code gives up. */
const UNSEEN =
  "Whatever writes these on Meatspace's machine, agents included, will then run on your other machines without you seeing it.";

type Tick = (item: SharedItem, machine: string, on: boolean) => void;

/** Admin › Sharing: what the other machines get, which of them, and what waits for review. */
export function SharingSection() {
  const { value, error, refresh } = useSharing(SHARING_POLL_MS.page);
  const [failed, setFailed] = useState<string>();
  const [opened, setOpened] = useState<string>();
  const [reviewing, setReviewing] = useState<SharedItem>();
  const [unreviewing, setUnreviewing] = useState<SharedType>();
  if (!value) return error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />;
  if (!value.machines.length) return <EmptyState icon="server" label="No other machines" />;
  const change = (url: string, body: unknown) => {
    setFailed(undefined);
    putJson(url, body).then(refresh, (e) => setFailed(errorText(e)));
  };
  const tick: Tick = (item, machine, on) => change("/api/sharing/ticks", { id: item.id, machine, on });
  const review = (type: SharedType, on: boolean) => change("/api/sharing/review", { type, on });
  const waiting = waitingItems(value);
  const item = value.items.find((i) => i.id === opened);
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
      <Machines machines={value.machines} />
      {SHARED_TYPES.map(({ id, runsCode }) => {
        const items = value.items.filter((i) => i.type === id);
        return (
          <Panel
            key={id}
            title={typeLabel(id)}
            aside={
              <Switch
                label="Review changes"
                checked={value.reviewed[id] ?? runsCode}
                onChange={(on) => (!on && runsCode ? setUnreviewing(id) : review(id, on))}
              />
            }
          >
            {items.length > 0 && <Items items={items} machines={value.machines} tick={tick} open={setOpened} />}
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
          onReview={() => {
            setOpened(undefined);
            setReviewing(item);
          }}
          onClose={() => setOpened(undefined)}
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
          <p className="ms-dialog-text">{UNSEEN}</p>
        </Dialog>
      )}
    </div>
  );
}

/** How each machine stands, with what to run on one that doesn't take everything yet. */
function Machines({ machines }: { machines: Machine[] }) {
  return (
    <Panel title="Machines">
      {machines.map((m) => (
        <div key={m.name}>
          <Row icons={<Icon name="server" />}>
            {m.name} <span className="ms-row-detail">· {standing(m)}</span>
          </Row>
          {m.sharedInstructions === false && (
            <div className="ms-share-command">
              <ToCopy label={`For text, run on ${m.name}`} text={`${CLIENT} shared-instructions on`} />
            </div>
          )}
          {m.connected && m.sharedCode !== true && (
            <div className="ms-share-command">
              {m.sharedInstructions !== undefined && m.sharedCode === undefined ? (
                <p className="ms-dialog-text">Update its client, in Hosts, for hooks and workflows.</p>
              ) : (
                <ToCopy
                  label={`For hooks and workflows${m.sharedInstructions ? "" : ", then"}, run on ${m.name}. Meatspace can then run anything there.`}
                  text={`${CLIENT} shared-code on`}
                />
              )}
            </div>
          )}
        </div>
      ))}
    </Panel>
  );
}

function standing({ connected, sharedInstructions, state }: Machine): string {
  if (!connected) return state?.at ? `away, as of ${when(state.at)}` : "away, nothing sent yet";
  if (sharedInstructions === undefined) return "its client needs an update";
  if (!sharedInstructions) return "sharing is off";
  return state?.error ? `couldn't send: ${state.error}` : "connected";
}

type ItemsProps = { items: SharedItem[]; machines: Machine[]; tick: Tick; open: (id: string) => void };

/** The items against the machines; on a phone, each item opens to them. */
function Items({ items, machines, tick, open }: ItemsProps) {
  const phone = usePhone();
  if (phone)
    return items.map((item) => {
      const states = machines.map((m) => onMachine(item, m));
      const bad = states.find((s) => s?.bad)?.word;
      // Those that have it or will: ticked, and nothing in the way.
      const on = machines.filter(
        (m, i) => !item.off.includes(m.name) && !["off there", "left out", "broken"].includes(states[i]?.word ?? ""),
      ).length;
      return (
        <Row key={item.id} icons={<Icon name={bad ? "alert" : "file"} />} onOpen={() => open(item.id)}>
          {item.name}{" "}
          <span className="ms-row-detail">
            · {[item.waiting && "waiting", bad, `${on} of ${machines.length}`].filter(Boolean).join(", ")}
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
                    <label>
                      <input
                        type="checkbox"
                        aria-label={`${item.name} on ${m.name}`}
                        checked={!item.off.includes(m.name)}
                        onChange={(e) => tick(item, m.name, e.currentTarget.checked)}
                      />
                      {state && <span className={state.bad ? "ms-share-bad" : "ms-row-detail"}>{state.word}</span>}
                    </label>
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
  onReview: () => void;
  onClose: () => void;
};

/** One item on each machine, with why where it isn't simply there. */
function ItemDialog({ item, machines, tick, onReview, onClose }: ItemDialogProps) {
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
