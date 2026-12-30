import type { LinkChatItem, LinkedSpaceChat } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { errorText } from "../api";
import { loadDraftText, saveDraftText } from "../chat/drafts";
import { InboxRow } from "../chat/InboxRow";
import { MessageBox } from "../chat/MessageBox";
import { DraftContext, draftStore, useDraftText } from "../replies/draft";
import { useReplyTheme } from "../replies/store";
import { MachineChip } from "../spaces/MachineMark";
import { IconButton } from "../ui/Icon";
import { Markdown } from "../ui/Markdown";
import { usePhone } from "../ui/phone";
import { StateIndicator } from "../ui/State";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { dismissLinked, sendLinked, useLinkedChat } from "./linked";
import "../space/space.css";
import "../chat/chat.css";
import "../chat/composer.css";
import "../spaces/machine.css";
import "./linked.css";

/** How a message that isn't in the chat there yet stands. */
const STATES: Record<Exclude<Pending["state"], "failed">, string> = {
  waiting: "Waiting for the connection",
  queued: "Queued there",
  delivered: "Delivered",
  answered: "Answered",
};
type Pending = LinkedSpaceChat["pending"][number];

/** The items as turns, each begun by what the agent was told. */
function turnsOf(items: LinkChatItem[]): LinkChatItem[][] {
  const turns: LinkChatItem[][] = [];
  for (const item of items) {
    const turn = turns.at(-1);
    if (!turn || item.kind === "you" || item.kind === "from") turns.push([item]);
    else turn.push(item);
  }
  return turns;
}

/**
 * A turn, drawn as this Meatspace's own chat draws one. What the other one says is untrusted: its links aren't followed
 * into this one (Markdown's `foreign`).
 */
function Turn({ items, ended }: { items: LinkChatItem[]; ended: boolean }) {
  const theme = useReplyTheme();
  const answer = ended ? items.findLast((i) => i.kind === "agent") : undefined;
  return (
    <section className={items[0]?.kind === "from" ? "ms-chat-turn ms-chat-turn-aside" : "ms-chat-turn"}>
      {items.map((item, i) => {
        // The other side gives no ids, and a turn only grows at its end.
        const key = `${item.at} ${i}`;
        if (item.kind === "you")
          return (
            <div key={key} className="ms-chat-user">
              <div className="ms-chat-said">{item.text}</div>
            </div>
          );
        if (item.kind === "from")
          return (
            <div key={key} className="ms-chat-rows">
              <InboxRow kind="linked" name={`From ${item.from}`} text={item.text} />
            </div>
          );
        if (item.kind === "note")
          return (
            <p key={key} className="ms-chat-notice">
              {item.text}
            </p>
          );
        const sheet = item === answer && ["ms-chat-answer", theme === "now" && "ms-sheet"];
        const className = ["ms-chat-agent", ...(sheet || [])].filter(Boolean).join(" ");
        return <Markdown key={key} text={item.text} className={className} styled foreign />;
      })}
    </section>
  );
}

type PendingProps = { message: Pending; onRetry: () => void; onDismiss: () => void };

function PendingSent({ message, onRetry, onDismiss }: PendingProps) {
  const { text, state, error } = message;
  return (
    <div className="ms-chat-pending" aria-busy={state !== "failed"}>
      <div className="ms-chat-user">
        <div className="ms-chat-said">{text}</div>
      </div>
      {state === "failed" ? (
        <div className="ms-chat-pending-failed" role="alert">
          <span>Not sent: {error}</span>
          <IconButton name="reset" label="Retry" className="ghost" onClick={onRetry} />
          <IconButton name="x" label="Dismiss" className="ghost" onClick={onDismiss} />
        </div>
      ) : (
        <span className="ms-linked-state">{STATES[state]}</span>
      )}
    </div>
  );
}

/** Keeps the newest in view while you're at the end. */
function useStaysAtEnd(changes: unknown) {
  const log = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what came in is why to scroll.
  useEffect(() => {
    if (atEnd.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [changes]);
  const onScroll = () => {
    const el = log.current;
    if (el) atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };
  return { log, onScroll };
}

/** A space of a linked Meatspace: its chat, and a box to write to its agent. */
export function LinkedSpaceView({ link, name: linkName, space }: { link: string; name?: string; space: string }) {
  const { value: chat, error, refresh } = useLinkedChat(link, space);
  const on = linkName ?? "the other Meatspace";
  // The view is made anew for each space.
  const kept = `linked:${link}:${space}`;
  // Held where a reply's options can reach it too, as in this Meatspace's own chat.
  const [draft] = useState(() => draftStore(loadDraftText(kept)));
  const text = useDraftText(draft);
  useEffect(() => draft.subscribe(() => saveDraftText(kept, draft.get())), [draft, kept]);
  const [failed, setFailed] = useState<string>();
  const phone = usePhone();
  const { log, onScroll } = useStaysAtEnd(`${chat?.items.length} ${chat?.pending.length}`);
  const send = () => {
    const message = text.trim();
    if (!message) return;
    draft.set("");
    setFailed(undefined);
    sendLinked(link, space, message)
      .then(() => refresh())
      .catch((e) => {
        draft.set(message);
        setFailed(errorText(e));
      });
  };
  const act = (done: Promise<unknown>) => {
    setFailed(undefined);
    done.then(() => refresh()).catch((e) => setFailed(errorText(e)));
  };
  const dismiss = (p: Pending) => act(dismissLinked(link, p.id));
  // The failed one goes only once the new one is kept, so the text can't be lost.
  const retry = (p: Pending) => act(sendLinked(link, space, p.text).then(() => dismissLinked(link, p.id)));
  if (!chat) return <section className="ms-space">{error ? <ErrorState message={error} /> : <LoadingState />}</section>;
  const { name, state } = chat.space;
  return (
    <section className="ms-space" aria-label={name}>
      <header className="ms-space-head ms-linked-head">
        <div className="ms-space-titlebar">
          <span className="ms-icon">
            <StateIndicator state={state} dot />
          </span>
          <div className="ms-space-heading">
            <h1 className="ms-space-title">
              <span className="ms-space-name">{name}</span>
            </h1>
            {linkName && <MachineChip space={{ host: linkName }} />}
          </div>
        </div>
      </header>
      {(error || chat.error || !chat.reachable) && (
        <ErrorState message={error ?? chat.error ?? `${on} can't be reached`} />
      )}
      <div className="ms-chat">
        <DraftContext value={draft}>
          <div className="ms-chat-log" ref={log} onScroll={onScroll}>
            <div className="ms-chat-column">
              {!chat.items.length && !chat.pending.length && !chat.error && !error && (
                <EmptyState label="No messages yet" />
              )}
              {turnsOf(chat.items).map((items, i, turns) => (
                <Turn
                  // biome-ignore lint/suspicious/noArrayIndexKey: turns only come at the end.
                  key={`${items[0]?.at} ${i}`}
                  items={items}
                  ended={i < turns.length - 1 || (state !== "working" && !chat.waiting)}
                />
              ))}
              {chat.waiting && <p className="ms-linked-asked">Waiting on an answer there: {chat.waiting}</p>}
              {chat.pending.map((p) => (
                <PendingSent key={p.id} message={p} onRetry={() => retry(p)} onDismiss={() => dismiss(p)} />
              ))}
            </div>
          </div>
        </DraftContext>
        <div className="ms-composer">
          {failed && <ErrorState message={failed} onDismiss={() => setFailed(undefined)} />}
          <MessageBox
            label={`Message ${name}`}
            placeholder={phone ? "Message" : `Message ${name}…`}
            value={text}
            onChange={draft.set}
            onSubmit={send}
          >
            <IconButton name="send" label="Send" type="submit" className="primary" disabled={!text.trim()} />
          </MessageBox>
        </div>
      </div>
    </section>
  );
}
