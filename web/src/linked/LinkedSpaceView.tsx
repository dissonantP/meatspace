import type { LinkChatItem } from "@meatspace/shared";
import { linkedId } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { errorText } from "../api";
import { ChatBell } from "../chat/ChatBell";
import { loadDraftFiles, loadDraftText, saveDraftText } from "../chat/drafts";
import { InboxRow } from "../chat/InboxRow";
import { MessageBox } from "../chat/MessageBox";
import { NotSent } from "../chat/NotSent";
import { DraftContext, draftStore, useDraftText } from "../replies/draft";
import { useReplyTheme } from "../replies/store";
import { OfflineChip } from "../spaces/HostOffline";
import { MachineChip } from "../spaces/MachineMark";
import { IconButton } from "../ui/Icon";
import { Markdown } from "../ui/Markdown";
import { usePhone } from "../ui/phone";
import { StateIndicator } from "../ui/State";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { dismissLinked, sendLinked, useLinkedChat } from "./linked";
import { type Pending, PendingSent } from "./PendingSent";
import { Said } from "./Said";
import "../space/space.css";
import "../chat/chat.css";
import "../chat/composer.css";
import "../spaces/machine.css";
import "./linked.css";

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
        if (item.kind === "you") return <Said key={key} text={item.text} />;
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

type ViewProps = {
  link: string;
  name?: string;
  space: string;
  /** Within another view of the space, which has the header. */
  bare?: boolean;
  /** Whether it can be written to from here. */
  writes?: boolean;
};

/** A space of a linked Meatspace: its chat, and a box to write to its agent. */
export function LinkedSpaceView(props: ViewProps) {
  const { link, name: linkName, space, bare, writes = true } = props;
  const { value: chat, error, refresh } = useLinkedChat(link, space);
  const on = linkName ?? "the other Meatspace";
  // The view is made anew for each space.
  const kept = linkedId(link, space);
  // Held where a reply's options can reach it too, as in this Meatspace's own chat.
  const [draft] = useState(() => draftStore(loadDraftText(kept)));
  const text = useDraftText(draft);
  useEffect(() => draft.subscribe(() => saveDraftText(kept, draft.get())), [draft, kept]);
  const [failed, setFailed] = useState<string>();
  // Why the message in the box didn't go.
  const [unsent, setUnsent] = useState<string>();
  const phone = usePhone();
  const { log, onScroll } = useStaysAtEnd(`${chat?.items.length} ${chat?.pending.length}`);
  const send = () => {
    const message = text.trim();
    if (!message) return;
    // Attached while the space could be operated: they'd be left behind.
    if (loadDraftFiles(kept).length) return setFailed(`What's attached can only go once ${on} can be reached`);
    draft.set("");
    setFailed(undefined);
    setUnsent(undefined);
    sendLinked(link, space, message)
      .then(() => refresh())
      .catch((e) => {
        draft.set(message);
        setUnsent(errorText(e));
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
  const wrong = error ?? chat.error ?? (chat.reachable ? undefined : `${on} can't be reached`);
  const body = (
    <>
      {wrong && <ErrorState message={wrong} onRetry={() => void refresh()} />}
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
          {!writes && <p className="ms-chat-notice">{on} lets you read this chat, not write in it.</p>}
          {failed && <ErrorState message={failed} onDismiss={() => setFailed(undefined)} />}
          {unsent && <NotSent error={unsent} onDismiss={() => setUnsent(undefined)} />}
          {writes && (
            <MessageBox
              label={`Message ${name}`}
              placeholder={phone ? "Message" : `Message ${name}…`}
              value={text}
              onChange={draft.set}
              onSubmit={send}
              onPaste={(e) => {
                if (!e.clipboardData.files.length) return;
                e.preventDefault();
                setFailed("Images and files need Full access on this link");
              }}
            >
              <IconButton name="send" label="Send" type="submit" className="primary" disabled={!text.trim()} />
            </MessageBox>
          )}
        </div>
      </div>
    </>
  );
  if (bare) return body;
  return (
    <section className="ms-space" aria-label={name}>
      <header className="ms-space-head ms-linked-head">
        <div className="ms-space-titlebar">
          <span className="ms-icon">{chat.reachable && <StateIndicator state={state} dot />}</span>
          <div className="ms-space-heading">
            <h1 className="ms-space-title">
              <span className="ms-space-name">{name}</span>
            </h1>
            {linkName &&
              (chat.reachable ? <MachineChip space={{ host: linkName }} /> : <OfflineChip host={linkName} />)}
          </div>
          <ChatBell chat={kept} />
        </div>
      </header>
      {body}
    </section>
  );
}
