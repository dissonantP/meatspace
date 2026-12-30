import { type AlertEvent, type NotificationSettings, type Notifier, type SendMode, SpaceTree } from "@meatspace/shared";
import { useEffect, useState } from "react";
import { api } from "../api";
import { useAutosavedFile } from "../ui/autosave";
import { Switch, TextField } from "../ui/Field";
import { InfoCard } from "../ui/InfoCard";
import { SaveStatus } from "../ui/SaveStatus";
import { type Segment, Segmented } from "../ui/Segmented";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { SwitchTree } from "../ui/SwitchTree";
import { changeNotifications, getNotifications, testPushover } from "./notifications";
import { Panel, Setting } from "./Panel";
import { PushPanels } from "./PushPanels";
import { TestRow } from "./TestRow";

const PUSHOVER_INFO =
  "Pushover is an app that delivers alerts to your phone. Your user key is on pushover.net once you log in; register an application there for its app token.";
const EVENTS: { event: AlertEvent; label: string }[] = [
  { event: "blocked", label: "is blocked" },
  { event: "crashed", label: "crashed" },
  { event: "updates", label: "has new updates" },
];

const SEND_MODES: Segment<SendMode>[] = [
  { value: "none", label: "None" },
  { value: "some", label: "Chosen spaces" },
  { value: "all", label: "All" },
];

/** The settings as the form holds them: Pushover's keys as typed, "" until a new one is. */
type Draft = Pick<NotificationSettings, "notifier" | "events" | "senders" | "sendMode"> & {
  userKey: string;
  appToken: string;
};

/**
 * Admin › Notifications: the default notifier, Pushover's keys with a test, push on this device
 * with a test, the devices with push on, and a switch per alert. Everything but push saves as you go.
 */
export function NotificationsSection() {
  const form = useAutosavedFile({
    load: getNotifications,
    save: ({ notifier, events, senders, sendMode, userKey, appToken }: Draft) =>
      changeNotifications({
        notifier,
        events,
        senders,
        sendMode,
        pushover: { ...(userKey ? { userKey } : {}), ...(appToken ? { appToken } : {}) },
      }),
    toDraft: ({ notifier, events, senders, sendMode }: NotificationSettings): Draft => ({
      notifier,
      events,
      senders,
      sendMode,
      userKey: "",
      appToken: "",
    }),
  });
  const { draft, setDraft, file } = form;
  if (form.loadError) return <ErrorState message={form.loadError} onRetry={form.reload} />;
  if (!draft || !file) return <LoadingState />;
  const set = (change: Partial<Draft>) => setDraft({ ...draft, ...change });
  const keysSet = file.pushover.userKey && file.pushover.appToken;
  const notifiers: Segment<Notifier>[] = [
    { value: "pushover", label: "Pushover" },
    { value: "device", label: "Device push" },
  ];
  return (
    <>
      <Panel title="Send alerts with" aside={<SaveStatus state={form.state} />}>
        <Setting name="Send with">
          <Segmented
            label="Send alerts with"
            segments={notifiers}
            value={draft.notifier}
            onChange={(notifier) => set({ notifier })}
          />
        </Setting>
        {draft.notifier === "device" && !file.pushDevices && (
          <p className="ms-notify-warning">
            No device has push on, so alerts go nowhere: turn it on below, or pick Pushover.
          </p>
        )}
      </Panel>
      <Panel title="Pushover" aside={<InfoCard label="Pushover">{PUSHOVER_INFO}</InfoCard>}>
        <KeyField
          label="User key"
          isSet={file.pushover.userKey}
          value={draft.userKey}
          onChange={(userKey) => set({ userKey })}
        />
        <KeyField
          label="App token"
          isSet={file.pushover.appToken}
          value={draft.appToken}
          onChange={(appToken) => set({ appToken })}
        />
        <TestRow disabled={!keysSet || form.state.saving} send={testPushover} />
      </Panel>
      {/* Push on or off changes how many devices have it, which the notifier warning reads. */}
      <PushPanels onChange={() => void form.flush().then(form.reload)} />
      <Panel title="Alert me when a space">
        <div className="ms-switches">
          {EVENTS.map(({ event, label }) => (
            <Switch
              key={event}
              label={label}
              checked={draft.events[event]}
              onChange={(on) => set({ events: { ...draft.events, [event]: on } })}
            />
          ))}
        </div>
      </Panel>
      <Panel
        title="Spaces that may send their own notification"
        about="Their agents can alert you with a message of their own, when they choose."
      >
        <Setting name="Which spaces">
          <Segmented
            label="Which spaces may send"
            segments={SEND_MODES}
            value={draft.sendMode}
            onChange={(sendMode) => set({ sendMode })}
          />
        </Setting>
        {draft.sendMode === "some" && <SpacePicker chosen={draft.senders} onChange={(senders) => set({ senders })} />}
      </Panel>
    </>
  );
}

/** Every space by name, in tree order with its depth, Home first. */
const flatten = (n: SpaceTree, depth = 0): { id: string; name: string; depth: number }[] => [
  { id: n.id, name: n.name, depth },
  ...n.children.flatMap((c) => flatten(c, depth + 1)),
];

/** A switch per space, as a tree: which agents may push a notification of their own (none until you allow one). */
function SpacePicker({ chosen, onChange }: { chosen: string[]; onChange: (ids: string[]) => void }) {
  const [spaces, setSpaces] = useState<ReturnType<typeof flatten>>([]);
  useEffect(() => {
    void api("/api/spaces")
      .then((r) => r.json())
      .then((t) => setSpaces(flatten(SpaceTree.parse(t))));
  }, []);
  // Nothing until they're here, so the chosen ones are in view from the start.
  if (!spaces.length) return null;
  return (
    <SwitchTree
      items={spaces}
      checked={new Set(chosen)}
      reveal={chosen}
      onChange={(id, on) => onChange(on ? [...chosen, id] : chosen.filter((x) => x !== id))}
    />
  );
}

/** A masked key: never shown, only whether one is set; typing replaces it. */
function KeyField({
  label,
  isSet,
  value,
  onChange,
}: {
  label: string;
  isSet: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <TextField
      label={label}
      type="password"
      autoComplete="off"
      spellCheck={false}
      placeholder={isSet ? "••••••••••••" : "Not set"}
      value={value}
      onChange={(e) => onChange(e.currentTarget.value)}
    />
  );
}
