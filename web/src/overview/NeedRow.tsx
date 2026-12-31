import { HOME_SPACE_ID, type Need, type NeedAction } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { DifferencesDialog } from "../admin/DifferencesDialog";
import { startUpdate } from "../admin/machines";
import { ReviewDialog, TakenDialog } from "../admin/ReviewDialog";
import { api, errorText, postJson } from "../api";
import { navigate } from "../route";
import { CliLoginDialog } from "../terminals/CliLoginDialog";
import { Dialog } from "../ui/Dialog";
import { RawDetails } from "../ui/RawDetails";
import { ErrorState } from "../ui/StatePatterns";
import { UpdateButton } from "../updates/UpdateButton";
import { useOverview } from "./overview";
import { TurnOn } from "./TurnOn";
import { UseShared } from "./UseShared";
import "./overview.css";

type Props = {
  need: Need;
  /** The one a link named. */
  linked?: boolean;
  /** Its first button is the page's one filled button. */
  first?: boolean;
};

/** One thing that needs the user, with the buttons that fix it. */
export function NeedRow({ need, linked, first }: Props) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (linked) ref.current?.scrollIntoView({ block: "center" });
  }, [linked]);
  return (
    <li ref={ref} className="ms-need" data-linked={linked || undefined}>
      <div className="ms-need-text">
        <p>{need.title}</p>
        <p className="ms-need-detail">{need.detail}</p>
        <RawDetails text={need.raw} />
      </div>
      <div className="ms-need-actions">
        {need.actions.map((action, i) => (
          <Action key={action.do} need={need} action={action} primary={first && i === 0} />
        ))}
      </div>
    </li>
  );
}

type ActionProps = { need: Need; action: NeedAction; primary?: boolean | undefined };

function Action({ need, action, primary }: ActionProps) {
  const { refresh } = useOverview();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);
  const done = () => void refresh();
  const close = () => {
    setOpen(false);
    done();
  };
  const send = (request: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    request()
      .then(refresh, (e) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  const button = (label: string, onClick: () => void) => (
    <>
      <button type="button" className={primary ? "primary" : undefined} disabled={busy} onClick={onClick}>
        {label}
      </button>
      {error && <ErrorState message={error} />}
    </>
  );
  const machine = need.machine ?? "";
  switch (action.do) {
    case "update": {
      const start = () => send(() => startUpdate(machine));
      const label = action.again ? "Try again" : "Update client";
      return (
        <>
          {button(label, () => (action.account ? setOpen(true) : start()))}
          {open && (
            <Dialog
              title={`Update the client on ${machine}?`}
              primary="Update"
              onPrimary={() => {
                setOpen(false);
                start();
              }}
              onClose={() => setOpen(false)}
            >
              <p className="ms-dialog-text">
                This also puts Claude on {machine} on Meatspace's account, including sessions you start yourself. To
                keep its own login, update by hand from its page in Admin › Ephemeral environments.
              </p>
            </Dialog>
          )}
        </>
      );
    }
    case "update-host":
      return action.byHand ? (
        button("How to update", () => document.querySelector(".ms-version")?.scrollIntoView({ block: "center" }))
      ) : (
        <UpdateButton again={action.again} primary={primary} started={done} />
      );
    case "turn-on":
      return <TurnOn machine={machine} what={action.what} plain={!primary} done={done} />;
    case "use-shared":
      return (
        <>
          {action.shows && button("Show differences", () => setOpen(true))}
          <UseShared
            machine={machine}
            take={action.take}
            all={action.all}
            done={done}
            plain={action.shows || !primary}
          />
          {open && (
            <DifferencesDialog
              machine={machine}
              of={{ paths: action.all.length ? action.all : action.take }}
              take={action.take}
              all={action.all}
              keep={() => postJson("/api/overview/dismiss", { id: need.id })}
              onClose={close}
            />
          )}
        </>
      );
    case "dismiss":
      return button(action.label, () => send(() => postJson("/api/overview/dismiss", { id: need.id })));
    case "retry":
      return button("Retry", () =>
        send(() => api(`/api/environments/${encodeURIComponent(action.environment)}/retry`, { method: "POST" })),
      );
    case "open":
      return button(action.label, () =>
        navigate({
          view: "admin",
          section: action.section,
          ...(action.item && { item: action.item }),
          ...(action.part && { part: action.part }),
        }),
      );
    case "review":
      return (
        <>
          {button("Review", () => setOpen(true))}
          {open && <ReviewDialog item={action.item} machines={action.machines} onClose={close} />}
        </>
      );
    case "review-taken":
      return (
        <>
          {button("Review", () => setOpen(true))}
          {open && <TakenDialog item={action} link={action.link} onClose={close} />}
        </>
      );
    case "login":
      return (
        <>
          {button("Log in", () => setOpen(true))}
          {open && <CliLoginDialog cli={action.cli} spaceId={HOME_SPACE_ID} onClose={close} />}
        </>
      );
  }
}
