import { SHARED_TYPES, type SharedItem, type SharedType } from "@meatspace/shared";
import { useState } from "react";
import { errorText, putJson } from "../api";
import { navigate } from "../route";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { forYourOk, headline, standing, takenTally } from "./copied";
import { ListRow } from "./ListRow";
import { Panel } from "./Panel";
import { ReviewDialog } from "./ReviewDialog";
import { SettingsHooks } from "./SettingsHooks";
import { SHARING_POLL_MS, typeLabel, typeName, useSharing, waitingItems } from "./sharing";
import { useTaking } from "./taking";
import "./sharing.css";

const REVIEW_WAITS = "anything new or changed isn't copied until you approve it.";

/** What switching review off for a type that runs code gives up. */
const UNSEEN =
  "Whatever writes these on the main machine, agents included, will then run on your other machines without you seeing it.";

const UNSEEN_TAKEN = "Whatever the Meatspace you take these from has in them will then run here without you seeing it.";

/**
 * Admin › Sharing: which machine or link to choose what's copied on, what waits for review, and what's reviewed. What a
 * machine or a link gets and gives is on its own page.
 */
export function SharingSection() {
  const { value, error, refresh } = useSharing(SHARING_POLL_MS.page);
  const [failed, setFailed] = useState<string>();
  const [reviewing, setReviewing] = useState<SharedItem>();
  const [unreviewing, setUnreviewing] = useState<SharedType>();
  const taking = useTaking(SHARING_POLL_MS.page);
  if (!value) return error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />;
  const machines = value.machines.length > 0;
  if (!taking.value && !machines)
    return taking.error ? <ErrorState message={taking.error} onRetry={taking.refresh} /> : <LoadingState />;
  const links = taking.value?.links ?? [];
  const linked = links.length > 0;
  if (!machines && !linked)
    return (
      <EmptyState
        icon="server"
        label="Nothing to share with yet. Add a Meatspace client machine in Ephemeral environments, under Other machines, or a link in Links."
      />
    );
  // With no machine to send to, the choice of what's reviewed is for what's taken.
  const reviewed = machines ? value.reviewed : (taking.value?.reviewed ?? {});
  const review = (type: SharedType, on: boolean) => {
    setFailed(undefined);
    putJson("/api/sharing/review", { type, on }).then(
      () => Promise.all([refresh(), taking.refresh()]),
      (e) => setFailed(errorText(e)),
    );
  };
  const waiting = waitingItems(value);
  return (
    <>
      {(failed ?? error) && <ErrorState message={failed ?? error ?? ""} />}
      <Panel title="What's copied" about="Chosen on each machine's and each link's own page.">
        {value.machines.map((m) => {
          return (
            <ListRow
              key={m.name}
              title={m.name}
              onOpen={() => navigate({ view: "admin", section: "hosts", item: m.name })}
              name={m.name}
              detail={[`Copied to it: ${headline(value.items, m)}`, ...standing(m)].join(" · ")}
            />
          );
        })}
        {links.map((l) => {
          const { has, of, waiting } = takenTally(l.items);
          const said = [`Copied from it: ${has} of ${of}`, ...(waiting ? [forYourOk(waiting)] : [])];
          return (
            <ListRow
              key={l.id}
              title={l.name}
              onOpen={() => navigate({ view: "admin", section: "links", item: l.name })}
              name={l.name}
              detail={l.items.length ? said.join(" · ") : "Nothing offered by it yet"}
            />
          );
        })}
      </Panel>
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
      {machines && value.settingsHooks.length > 0 && (
        <Panel title="Hooks in settings.json">
          <SettingsHooks hooks={value.settingsHooks} onMoved={refresh} />
        </Panel>
      )}
      {value.left.length > 0 && (
        <Panel title="Not shared">
          {value.left.map(({ path, why }) => (
            <div key={path} className="ms-whole-rows">
              <Row icons={<Icon name="slash" />}>
                {path} <span className="ms-row-detail">· {why}</span>
              </Row>
            </div>
          ))}
        </Panel>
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
    </>
  );
}
