import type { NotificationSettings } from "@meatspace/shared";
import { type ToggleEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { changeNotifications, getNotifications } from "../admin/notifications";
import { ownListedSubscription, pushDevices, pushSupported, turnPushOn } from "../admin/push";
import { errorText } from "../api";
import { Link } from "../Link";
import { useAnchored } from "../ui/anchor";
import { Switch } from "../ui/Field";
import { IconButton } from "../ui/Icon";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import "./chat-options.css";

type State = { settings: NotificationSettings; here: boolean };

/** What notifications can be set up in this browser: the chat's bell is on the server, push is each browser's own. */
async function load(): Promise<State> {
  const settings = await getNotifications();
  const here = pushSupported() && !!(await ownListedSubscription(await pushDevices()));
  return { settings, here };
}

/** The chat's bell: a popover that turns on being told of its replies, and push in this browser where that's missing. */
export function ChatBell({ chat }: { chat: string }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>();
  const [error, setError] = useState<string>();
  useAnchored(open, card, button);
  const reload = useCallback(() => load().then(setState, (e) => setError(errorText(e))), []);
  // Anew on opening: Admin, or another browser, may have changed it.
  useEffect(() => {
    void open;
    void reload();
  }, [open, reload]);

  const on = !!state?.settings.chats.includes(chat);
  const byPush = state?.settings.notifier === "device";
  const { pushover } = state?.settings ?? {};
  const run = async (change: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await change();
    } catch (e) {
      setError(errorText(e));
    }
    await reload();
  };
  const toggle = (to: boolean) =>
    run(async () => {
      // First, while the tap still allows asking for permission.
      const push = to && byPush && !state?.here && pushSupported() ? turnPushOn() : undefined;
      // A refusal is reported once the bell itself is saved and shown: it still rings on other devices.
      push?.catch(() => {});
      await changeNotifications({ chat: { key: chat, on: to } });
      await reload();
      await push;
    });

  return (
    <>
      <IconButton
        ref={button}
        name={on ? "bellring" : "bell"}
        label={on ? "Notifications on for this chat" : "Notify me about this chat"}
        className={on ? "ghost ms-chat-bell on" : "ghost ms-chat-bell"}
        popoverTarget={id}
        aria-expanded={open}
      />
      <div
        ref={card}
        id={id}
        popover="auto"
        role="dialog"
        aria-label="Notifications"
        className="ms-popover ms-chat-options"
        onToggle={(e: ToggleEvent<HTMLDivElement>) => setOpen(e.newState === "open")}
      >
        <div className="ms-options-title">Notifications</div>
        {!state ? (
          !error && <LoadingState />
        ) : (
          <>
            <Switch label="Notify me when it replies" checked={on} onChange={(to) => void toggle(to)} />
            {on && byPush && !state.here && pushSupported() && (
              <Switch label="Push in this browser" checked={false} onChange={() => void run(turnPushOn)} />
            )}
            {on && byPush && !pushSupported() && (
              <p className="ms-chat-bell-note">This browser can't get push notifications here.</p>
            )}
            {on && !byPush && !(pushover?.userKey && pushover.appToken) && (
              <p className="ms-chat-bell-note">
                <Link to={{ view: "admin", section: "notifications" }}>Add your Pushover keys</Link>
              </p>
            )}
          </>
        )}
        {error && <ErrorState message={error} />}
      </div>
    </>
  );
}
