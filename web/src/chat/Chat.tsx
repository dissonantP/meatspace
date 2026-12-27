import {
  type AgentCrash,
  type acp,
  type ChatItem,
  type DeliveredEntry,
  FROM_AGENTS,
  inboxEntryOf,
  LOCAL_HOST,
  type PermissionItem,
  plainReply,
  QUIET_TOKEN,
  type QuestionItem,
  splitBriefings,
  withoutQuietToken,
} from "@meatspace/shared";
import { memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { ConversationMode } from "../conversation/ConversationMode";
import { markOf as readFrom } from "../conversation/news";
import { useSpeechAvailable } from "../conversation/useSpeechAvailable";
import { useSessionStream } from "../sessionStream";
import type { Space } from "../spaces/spaces";
import { Glyph, IconButton } from "../ui/Icon";
import { useImageLinks } from "../ui/imageLinks";
import { Markdown } from "../ui/Markdown";
import { StateIndicator } from "../ui/State";
import { LoadingState } from "../ui/StatePatterns";
import { attachmentsOf } from "./attachments";
import { BackgroundWork } from "./BackgroundWork";
import { Composer } from "./Composer";
import { CrashCard } from "./CrashCard";
import { ImageViewer, Thumb } from "./ImageViewer";
import { BriefingRow, InboxRow } from "./InboxRow";
import { senderName } from "./inboxEntries";
import { LoginCard } from "./LoginCard";
import { isOpen, markOf, PermissionCard } from "./PermissionCard";
import { Plan } from "./Plan";
import { type PendingMessage, usePendingMessages } from "./pendingMessages";
import { QuestionCard } from "./QuestionCard";
import { Queue, type QueueProps } from "./Queue";
import { answeredText, isOpen as isWaiting } from "./questionForm";
import { listedTaskIds, SessionWorkList, useSessionWork } from "./SessionWorkList";
import { Thought } from "./Thought";
import { ToolGroup, useCollapseToolCalls } from "./ToolGroup";
import { type ToolCallItem, ToolRow } from "./ToolRow";
import { Time, TimesContext, useShowTimestamps } from "./timestamps";
import { useAttachments } from "./useAttachments";
import { BlockedChildren, isBlocked } from "./Waiting";
import "./chat.css";

/**
 * A space's Chat tab: its agent's conversation, live, over what waits for it and the composer, and a
 * note while its host is offline. A space with no agent yet shows its preamble, if it has one, as context, over the composer; the first
 * message starts it. From sending until the turn ends, the log ends with a working row (Waking… while its agent is asleep). Files
 * dropped anywhere on it are attached to the message. While its agent is crashed or restarting, the
 * chat ends with that and the composer is off; while it waits for its CLI's login, the chat ends
 * with Log in, and messages sent meanwhile wait. Over the composer, with what waits for the agent:
 * its subspaces blocked on you, each a row that opens to the card to answer them on.
 */
export function Chat(props: ChatProps) {
  return (
    <ImageViewer space={props.space.id} folder={props.space.folder}>
      <ChatTab {...props} />
    </ImageViewer>
  );
}

type ChatProps = {
  space: Space;
  onChange: () => Promise<void>;
} & Pick<QueueProps, "spaceOf" | "routeTo">;

function ChatTab({ space, onChange, spaceOf, routeTo }: ChatProps) {
  const url = space.agentId && `/api/spaces/${encodeURIComponent(space.id)}/agent/events`;
  const [generation, setGeneration] = useState(0);
  // A new conversation's agent gets a stream of its own.
  const { session, items, commands, queue, delivered } = useSessionStream(url, `${space.agentId}:${generation}`);
  // Only the newest runs are drawn at first; the rest come as you scroll up to them.
  const [collapse] = useCollapseToolCalls();
  const [stamps] = useShowTimestamps();
  const timeOf = useMemo(
    () => (stamps ? (at: string) => items[Number.parseInt(at, 10)]?.at : () => undefined),
    [stamps, items],
  );
  const [showing, setShowing] = useState(RUNS);
  const chatItems = useMemo(() => items.map(({ item }) => item), [items]);
  const all = useMemo(() => runsOf(shownItems(chatItems, delivered)), [chatItems, delivered]);
  const showMore = useCallback(() => setShowing((n) => n + RUNS), []);
  const runs = all.slice(-showing);
  const earlier = all.length - runs.length;
  const attachments = useAttachments(space.id);
  const sent = usePendingMessages(chatItems, queue);
  const followed = useMemo(() => [items, sent.pending], [items, sent.pending]);
  const crash = space.crash ?? session?.crash;
  const restart = useRestart(space.id, crash, onChange, () => setGeneration((g) => g + 1));
  // The stream's session, once it has one, is newer than the polled space's state.
  const live = session !== undefined && session.state !== "dead";
  const restarting = !live && (restart.restarting || space.state === "restarting");
  const crashed = !live && !restarting && (session ? !!session.crash : space.state === "crashed");
  const down = crashed || restarting;
  const [sending, setSending] = useState(false);
  // Bumped on each send, so the log scrolls down to what you sent even if you'd scrolled up.
  const [sentCount, setSentCount] = useState(0);
  const sessionWork = useSessionWork(space.id);
  const speech = useSpeechAvailable();
  /** While conversation mode is open: the newest item the chat had when it opened. */
  const [talking, setTalking] = useState<{ mark: string }>();
  // Sent, until the stream says a turn started (one too quick to show as running still moves
  // lastPromptAt) or the state moved (the turn the message waited behind ended).
  // What the first message takes along: a new space's preamble, or the summary after a change of agent CLI.
  const firstContext = space.agentId ? session?.handover : space.preamble;
  const state = session?.state;
  const turn = session?.lastPromptAt;
  const wasAsleep = useRef(false);
  useEffect(() => {
    void turn;
    // Waking ends asleep → idle before the turn it was woken for starts: keep showing it until then.
    const woke = wasAsleep.current && state === "idle";
    wasAsleep.current = state === "asleep";
    if (!woke) setSending(false);
  }, [state, turn]);
  // What you sent that the stream hasn't shown yet: in the log, or waiting in the queue while the agent works.
  const queued = sent.pending.filter((m) => m.status === "sending" && state === "running");
  const inLog = sent.pending.filter((m) => !queued.includes(m));
  // An agent's message waking it (not yours, which `sending` covers): the polled space says it's taking one.
  const waking = state === "asleep" && space.state === "working";
  // From sending until the turn ends, unless the agent waits on you or the message waits for its host or login.
  const working =
    (sending || state === "running" || waking) &&
    !down &&
    space.state !== "blocked" &&
    !space.offlineHost &&
    !space.loginRequired;
  const busy = session?.state === "running" || !!session?.background;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop target only; the paperclip attaches by keyboard
    <div
      className="ms-chat"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        // Never the browser's own drop, which would open the file in place of the App.
        e.preventDefault();
        if (!down) attachments.attach([...e.dataTransfer.files]);
      }}
    >
      <TimesContext.Provider value={timeOf}>
        <Log follow={followed} jump={sentCount} earlier={earlier}>
          {earlier > 0 && <Earlier onVisible={showMore} />}
          {turnsOf(runs).map((turn, n, turns) => {
            const render = (run: Run) => (
              <RunView
                key={run.at}
                run={run}
                streaming={state === "running" && run === runs.at(-1)}
                spaceId={space.id}
                spaceOf={spaceOf}
              />
            );
            const { head, folded, tail } = collapse
              ? foldTurn(turn, working && n === turns.length - 1)
              : foldQuiet(turn);
            const part = (run: Run): Part => ({ at: run.at, apart: isStep(run), node: render(run) });
            const parts = head.map(part);
            if (folded[0])
              parts.push({
                at: folded[0].at,
                apart: true,
                node: (
                  <ToolGroup key="steps" count={stepsOf(folded)} muted={folded.some(isQuietRun)} at={folded[0].at}>
                    {folded.map(render)}
                  </ToolGroup>
                ),
              });
            parts.push(...tail.map(part));
            return (
              <section key={turn[0]?.at} className={turnClass(turn)}>
                {isFromAgent(turn) ? setApart(parts) : parts.map((p) => p.node)}
              </section>
            );
          })}
          {inLog.map((m) => (
            <PendingRow key={m.key} message={m} onRetry={() => sent.retry(m)} onDismiss={() => sent.dismiss(m.key)} />
          ))}
          {firstContext && (
            <div className="ms-chat-context">
              <div className="ms-chat-context-label">Context, sent with your first message</div>
              {firstContext}
            </div>
          )}
          {url && !session && <LoadingState />}
          {working && (
            <div className="ms-chat-working" role="status">
              <StateIndicator state="working" label={workingLabel(state, sending)} />
            </div>
          )}
          {down && (
            <CrashCard
              cli={space.agentCli}
              // The space's has the exit status, which follows after the stream has ended.
              crash={crash}
              restarting={restarting}
              error={restart.error}
              onRestart={() => void restart.start()}
            />
          )}
          {space.loginRequired && (
            <LoginCard cli={space.agentCli} spaceId={space.id} onChange={() => void onChange()} />
          )}
          {space.offlineHost && <OfflineNote host={space.offlineHost} />}
        </Log>
      </TimesContext.Provider>
      <Composer
        spaceId={space.id}
        name={space.name}
        busy={busy}
        session={session}
        commands={commands}
        remote={(space.host ?? LOCAL_HOST) !== LOCAL_HOST}
        attachments={attachments}
        disabled={down}
        // Not before the chat is here, or all of it would pass for new and be read out.
        onTalk={speech && (!url || session) ? () => setTalking({ mark: readFrom(items) }) : undefined}
        onSent={() => void onChange()}
        onSending={setSending}
        onSend={(...args: Parameters<typeof sent.send>) => {
          setSentCount((n) => n + 1);
          return sent.send(...args);
        }}
      >
        <BackgroundWork spaceId={space.id} session={session} hidden={listedTaskIds(sessionWork.work)} />
        <SessionWorkList spaceId={space.id} sessionWork={sessionWork} session={session} />
        <BlockedChildren spaces={space.children.map(spaceOf).filter(isBlocked)} />
        <Queue spaceId={space.id} entries={queue} sending={queued} spaceOf={spaceOf} routeTo={routeTo} />
      </Composer>
      {talking && (
        <ConversationMode
          space={space}
          session={session}
          items={items}
          mark={talking.mark}
          queued={queue.length + sent.pending.filter((m) => m.status === "sending").length}
          down={down}
          blocked={space.children.map(spaceOf).filter(isBlocked)}
          onSent={() => void onChange()}
          onClose={() => setTalking(undefined)}
        />
      )}
    </div>
  );
}

/** What the wait says: the agent waking, your message still on its way to it (before any turn started), or the agent working. */
export function workingLabel(state: string | undefined, sending: boolean) {
  if (state === "asleep") return "Waking…";
  return sending && state !== "running" ? "Sending your message…" : "Working…";
}

/** How many runs of the chat are drawn at first, and how many more each time you scroll up to the top. */
const RUNS = 40;

/** Empty, at the top of the log while there's more above; it asks for more when it comes into view. */
function Earlier({ onVisible }: { onVisible: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && onVisible());
    seen.observe(el);
    return () => seen.disconnect();
  }, [onVisible]);
  return <div ref={ref} aria-hidden />;
}

/**
 * Restarting the space's crashed agent: `restarting` from Restart, for this crash, until the agent is
 * back on the reopened stream (`reopen`); `error` if it failed.
 */
function useRestart(spaceId: string, crash: AgentCrash | undefined, onChange: () => Promise<void>, reopen: () => void) {
  /** When the crash being restarted from happened. */
  const [from, setFrom] = useState<string>();
  const [error, setError] = useState<string>();
  const start = async () => {
    setFrom(crash?.at);
    setError(undefined);
    const restarted = spaceAgentApi(spaceId).restart();
    // The space shows restarting meanwhile.
    void onChange();
    try {
      await restarted;
      // The crashed agent's stream has ended; a new one shows it back.
      reopen();
    } catch (e) {
      setError(errorText(e));
      setFrom(undefined);
    }
    await onChange();
  };
  return { restarting: from !== undefined && from === crash?.at, error, start };
}

type Message = Extract<ChatItem, { kind: "message" }> & { role: "user" | "agent" };

/** A prompt that delivered an inbox entry, as who it's from (once the stream has sent it) and its text. */
type InboxItem = { kind: "inbox"; entry?: DeliveredEntry; text: string };
/** A briefing that went on top of a prompt. */
type BriefingItem = { kind: "briefing"; text: string };
type Shown = ChatItem | InboxItem | BriefingItem;

type NoticeItem = Extract<ChatItem, { kind: "notice" }>;
type RowItem = ToolCallItem | ThoughtItem | InboxItem | BriefingItem | NoticeItem;
type ThoughtItem = Extract<ChatItem, { kind: "message" }> & { role: "thought" };
type PlanItem = Extract<ChatItem, { kind: "plan" }>;

/** A row, and for a tool call, its permission request once answered. */
type Row = { at: string; item: RowItem; permission?: PermissionItem };
/**
 * The chat's items as shown: each message with text, each plan with entries, and each run of tool calls and
 * thinking together, so they stack like a list. A tool call waiting on a permission request is its card
 * instead; once answered, its row is marked with the answer. A question waiting on you is its card, in place
 * of the tool call that asked it; once answered, the answer is your message. `at` is the first item's
 * position, which is stable: items are only ever replaced in place.
 */
type Run =
  | { at: string; message: Message; rows?: never; plan?: never; permission?: never; question?: never }
  | { at: string; plan: acp.Plan; rows?: never; message?: never; permission?: never; question?: never }
  | { at: string; rows: Row[]; plan?: never; message?: never; permission?: never; question?: never }
  | { at: string; question: QuestionItem; rows?: never; plan?: never; message?: never; permission?: never }
  | {
      at: string;
      permission: PermissionItem;
      tool: ToolCallItem;
      rows?: never;
      plan?: never;
      message?: never;
      question?: never;
    };
/**
 * The chat's items as shown, each keyed by its position: your prompt splits into the briefings on
 * top of it, then your message, or the inbox entry it delivered (one of `delivered`).
 */
function shownItems(items: ChatItem[], delivered: DeliveredEntry[]): { at: string; item: Shown }[] {
  return items.flatMap((item, at): { at: string; item: Shown }[] => {
    if (item.kind !== "message" || item.role !== "user") return [{ at: `${at}`, item }];
    const { briefings, text } = splitBriefings(textOf(item.content));
    const shown = briefings.map((b, n) => ({ at: `${at}.${n}`, item: { kind: "briefing", text: b } as BriefingItem }));
    const entryId = inboxEntryOf(text);
    const rest: Shown = entryId
      ? {
          kind: "inbox",
          entry: delivered.find((e) => e.id === entryId),
          // Its text is what follows the line on top, about who it's from.
          text: text.slice(text.indexOf("\n\n") + 2),
        }
      : { ...item, content: briefings.length ? [{ type: "text", text }] : item.content };
    return [...shown, { at: `${at}`, item: rest }];
  });
}

/** Whether a row goes into the run before it: inbox entries and briefings open runs, which only briefings join. */
const joins = (last: Run, item: RowItem) =>
  item.kind === "inbox"
    ? false
    : item.kind === "briefing"
      ? isBriefingRun(last)
      : !isInboxRun(last) && !isBriefingRun(last);

/** An inbox entry the agent handled, which begins a turn of its own. */
export const isInboxRun = (run: Run) => run.rows?.[0]?.item.kind === "inbox";

/** Briefings that went on top of your message, before it. */
const isBriefingRun = (run: Run) => run.rows?.[0]?.item.kind === "briefing";

/** The inbox entry that started a turn, if one did. */
function openerOf(turn: Run[]) {
  const item = turn.find((run) => !isBriefingRun(run))?.rows?.[0]?.item;
  return item?.kind === "inbox" ? item : undefined;
}
const turnClass = (turn: Run[]) => (openerOf(turn) ? "ms-chat-turn ms-chat-turn-inbox" : "ms-chat-turn");
const isFromAgent = (turn: Run[]) => FROM_AGENTS.has(openerOf(turn)?.entry?.kind);

/** A piece of a turn as drawn; `apart` if it's the agents' business rather than written to you. */
type Part = { at: string; apart: boolean; node: ReactNode };

/** Not a reply and not a card waiting on you. */
const isStep = (run: Run) => !run.message && !isCard(run);

/**
 * In a turn another agent's message started, that message and the steps it set off look apart (task 465);
 * what's written to you looks as it always does (task 470). Neighbors that look apart share one box.
 */
function setApart(parts: Part[]): ReactNode[] {
  const groups: Part[][] = [];
  for (const part of parts) {
    const last = groups.at(-1);
    if (last && last[0]?.apart === part.apart) last.push(part);
    else groups.push([part]);
  }
  return groups.flatMap((group) =>
    group[0]?.apart ? (
      <div key={group[0].at} className="ms-chat-agents">
        {group.map((p) => p.node)}
      </div>
    ) : (
      group.map((p) => p.node)
    ),
  );
}

/** What opens a turn: the briefings on your message, then the message, or the inbox entry. */
const headOf = (turn: Run[]): Run[] => {
  const briefings = turn.findIndex((run) => !isBriefingRun(run));
  return turn.slice(0, (briefings < 0 ? turn.length : briefings) + 1);
};

/**
 * The runs split into turns: each begins at a message of yours or an inbox entry, with the briefings on
 * top of it, and holds what the agent did after it.
 */
export function turnsOf(runs: Run[]): Run[][] {
  const turns: Run[][] = [];
  for (const run of runs) {
    const last = turns.at(-1);
    const opened = last?.every(isBriefingRun);
    if (
      !last ||
      (isInboxRun(run) && !opened) ||
      (run.message?.role === "user" && !opened) ||
      (isBriefingRun(run) && !opened)
    )
      turns.push([run]);
    else last.push(run);
  }
  return turns;
}

/**
 * A turn with everything between your message and its final answer folded: the rest of the turn is
 * `shown`, after the first run (your message). While the turn runs, its current step (the last run's
 * last row) stays shown and folds away once the next step starts; a card waiting on you never folds.
 */
function foldTurn(turn: Run[], live: boolean): { head: Run[]; folded: Run[]; tail: Run[] } {
  const head = headOf(turn);
  const after = turn
    .slice(head.length)
    .flatMap((run): Run[] => (run.rows ? run.rows.map((row) => ({ ...run, at: row.at, rows: [row] })) : [run]));
  const final = finalAnswer(after);
  const tail = after.filter(
    (run, i) => !isQuietRun(run) && (final.includes(run) || isCard(run) || (live && i === after.length - 1)),
  );
  const folded = after.filter((run) => !tail.includes(run));
  return { head, folded, tail };
}
const isQuietRun = (run: Run) => !!run.message?.quiet;

/** With tool calls left as they are, only a turn's flagged replies go into its steps. */
function foldQuiet(turn: Run[]): { head: Run[]; folded: Run[]; tail: Run[] } {
  const head = headOf(turn);
  const after = turn.slice(head.length);
  return { head, folded: after.filter(isQuietRun), tail: after.filter((run) => !isQuietRun(run)) };
}

/**
 * The turn's final answers: the last agent text, plus the agent text before it when only a lone tool call
 * sits between (an answer split by a call, e.g. a status update). Tool calls after the last text don't count.
 */
export function finalAnswer(after: Run[]): Run[] {
  const isAgent = (run: Run) => run.message?.role === "agent" && !run.message.quiet;
  const end = after.findLastIndex(isAgent);
  if (end < 0 || after.slice(end + 1).some((run) => run.message && !run.message.quiet)) return [];
  const answer: Run[] = [after[end] as Run];
  for (let i = end - 1; i >= 0; i--) {
    const run = after[i] as Run;
    if (isAgent(run)) answer.unshift(run);
    else if (!(run.rows && isAgent(after[i - 1] ?? run))) break;
  }
  return answer;
}
const isCard = (run: Run) => !!(run.permission || run.question);
const stepsOf = (runs: Run[]) => runs.length;

function RunView({
  run,
  streaming,
  spaceId,
  spaceOf,
}: { run: Run; streaming: boolean; spaceId: string } & Pick<QueueProps, "spaceOf">) {
  if (run.rows)
    return (
      <div className="ms-chat-rows">
        {run.rows.map(({ at, item, permission }) => (
          <ChatRow key={at} item={item} permission={permission} spaceOf={spaceOf} />
        ))}
      </div>
    );
  if (run.plan) return <Plan plan={run.plan} />;
  if (run.permission) return <PermissionCard spaceId={spaceId} permission={run.permission} tool={run.tool} />;
  if (run.question) return <QuestionCard spaceId={spaceId} question={run.question} />;
  return (
    <Message
      by={run.message.role}
      text={textOf(run.message.content)}
      at={run.at}
      steering={run.message.steering}
      streaming={streaming}
    />
  );
}

function runsOf(shown: { at: string; item: Shown }[]): Run[] {
  const items = shown.map(({ item }) => item);
  const calls = new Set(items.flatMap((i) => (i.kind === "tool_call" ? [i.toolCall.toolCallId] : [])));
  const permissions = new Map(
    items.flatMap((i) => (i.kind === "permission" ? [[i.toolCall.toolCallId, i] as const] : [])),
  );
  const asked = new Set(items.flatMap((i) => (i.kind === "question" && i.toolCallId ? [i.toolCallId] : [])));
  const runs: Run[] = [];
  const addRow = (at: string, item: RowItem) => {
    const permission = item.kind === "tool_call" ? permissions.get(item.toolCall.toolCallId) : undefined;
    const last = runs.at(-1);
    if (item.kind === "tool_call" && permission && isOpen(permission)) runs.push({ at, permission, tool: item });
    // An inbox entry is a run of its own: it starts a turn.
    else if (last?.rows && joins(last, item)) last.rows.push({ at, item, permission });
    else runs.push({ at, rows: [{ at, item, permission }] });
  };
  for (const { at, item } of shown) {
    if (item.kind === "tool_call" && asked.has(item.toolCall.toolCallId)) continue;
    if (isRow(item)) addRow(at, item);
    // A request for a call the chat doesn't have stands in for it (with no tool name, so its title is the name).
    else if (item.kind === "permission" && !calls.has(item.toolCall.toolCallId))
      addRow(at, { kind: "tool_call", toolCall: item.toolCall as acp.ToolCall });
    else if (isPlan(item)) runs.push({ at, plan: item.plan });
    else if (isMessage(item)) runs.push({ at, message: item });
    else if (item.kind === "question" && isWaiting(item)) runs.push({ at, question: item });
    else if (item.kind === "question") {
      const text = answeredText(item);
      if (text) runs.push({ at, message: { kind: "message", role: "user", content: [{ type: "text", text }] } });
    }
  }
  return runs;
}
const hasText = (item: Extract<ChatItem, { kind: "message" }>) =>
  (item.role === "user" ? textOf(item.content) : withoutQuietToken(textOf(item.content))).trim() !== "";
/** A message with text, or a flagged reply, which counts even with nothing besides the token. */
export const isMessage = (item: Shown): item is Message =>
  item.kind === "message" && (item.role === "user" || item.role === "agent") && (!!item.quiet || hasText(item));
const isRow = (item: Shown): item is RowItem =>
  item.kind === "tool_call" ||
  item.kind === "inbox" ||
  item.kind === "briefing" ||
  item.kind === "notice" ||
  (item.kind === "message" && item.role === "thought" && hasText(item));
const isPlan = (item: Shown): item is PlanItem => item.kind === "plan" && item.plan.entries.length > 0;

function ChatRow({ item, permission, spaceOf }: Omit<Row, "at"> & Pick<QueueProps, "spaceOf">) {
  switch (item.kind) {
    case "tool_call":
      return <ToolRow item={item} mark={permission && markOf(permission)} />;
    case "inbox":
      return (
        <InboxRow
          kind={item.entry?.kind}
          name={item.entry ? senderName(item.entry, spaceOf) : "Meatspace"}
          text={item.text}
        />
      );
    case "briefing":
      return <BriefingRow briefing={item.text} />;
    case "notice":
      return <p className="ms-chat-notice">{item.notice.title}</p>;
    default:
      return <Thought text={plainReply(textOf(item.content))} />;
  }
}

const textOf = (blocks: acp.ContentBlock[]) => blocks.map((b) => (b.type === "text" ? b.text : "")).join("");

/** An agent's reply as Markdown; your message as a flat block of its plain text, then a line per attached file. */
export const Message = memo(function Message({
  by,
  text,
  at,
  steering,
  streaming,
}: {
  by: Message["role"];
  text: string;
  at?: string;
  /** Sent into the turn that was running. */
  steering?: boolean;
  /** Still coming in. */
  streaming?: boolean;
}) {
  const links = useImageLinks();
  if (by === "agent") {
    const said = withoutQuietToken(text);
    return (
      <>
        {!said && text.includes(QUIET_TOKEN) ? (
          <p className="ms-chat-notice">Muted reply with no text</p>
        ) : (
          <Markdown text={said} className="ms-chat-agent" styled streaming={streaming} />
        )}
        {at && <Time at={at} />}
      </>
    );
  }
  const { text: said, files } = attachmentsOf(text.trim());
  // Images attached show as thumbnails that open full size; their names stay listed with the other files.
  const thumbs = files.flatMap((f) => {
    const path = links?.pathOf(f.path);
    return path ? [{ ...f, rel: path }] : [];
  });
  return (
    <div className="ms-chat-user">
      {steering && <div className="ms-chat-steering">Steering</div>}
      {said && <div className="ms-chat-said">{said}</div>}
      {at && <Time at={at} />}
      {thumbs.length > 0 && (
        <div className="ms-chat-thumbs">
          {thumbs.map((f) => (
            <Thumb
              key={f.path}
              space={links?.space ?? ""}
              path={f.rel}
              name={f.name}
              onOpen={() => links?.open(f.rel)}
            />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <ul className="ms-chat-files" aria-label="Attached">
          {files.map((f) => (
            <li key={f.path} title={f.path}>
              <Glyph name={IMAGE.test(f.name) ? "image" : "file"} />
              <span className="ms-chat-file-name">{f.name}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});

/** A message you sent that the stream hasn't shown yet: dimmed while it goes, with Retry and Dismiss if it failed. */
function PendingRow({
  message,
  onRetry,
  onDismiss,
}: {
  message: PendingMessage;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const failed = message.status === "failed";
  return (
    <div className={`ms-chat-pending${failed ? " failed" : ""}`} aria-busy={!failed}>
      <Message by="user" text={message.text} />
      {failed && (
        <div className="ms-chat-pending-failed" role="alert">
          <span>Not sent: {message.error}</span>
          <IconButton name="reset" label="Retry" className="ghost" onClick={onRetry} />
          <IconButton name="x" label="Dismiss" className="ghost" onClick={onDismiss} />
        </div>
      )}
    </div>
  );
}

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|heic)$/i;

function OfflineNote({ host }: { host: string }) {
  return (
    <p className="ms-chat-offline" role="status">
      <Glyph name="plugoff" />
      <span>
        <span className="ms-chat-offline-host">{host}</span> is offline
      </span>
    </p>
  );
}

/**
 * The scrolling log, its content in one centered column. It opens at the bottom and stays there as
 * `follow` changes (and always when `jump` does) and as it shrinks (a phone's keyboard opening, the composer growing), unless you've
 * scrolled up. `earlier` is how many runs aren't drawn above.
 */
function Log({
  follow,
  jump,
  earlier,
  children,
}: {
  follow?: unknown;
  jump: number;
  earlier: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  // When more comes in above, what you were looking at stays where it is.
  const was = useRef({ earlier, height: 0 });
  useLayoutEffect(() => {
    const log = ref.current;
    if (!log) return;
    if (earlier < was.current.earlier && !atBottom.current) log.scrollTop += log.scrollHeight - was.current.height;
    was.current = { earlier, height: log.scrollHeight };
  });
  const top = useRef(0);
  const stickToBottom = useCallback(() => {
    const log = ref.current;
    if (log && atBottom.current) log.scrollTop = log.scrollHeight;
  }, []);
  useLayoutEffect(() => {
    void follow;
    stickToBottom();
  }, [follow, stickToBottom]);
  // Sending a message scrolls to it, whatever you were looking at.
  useLayoutEffect(() => {
    if (!jump) return;
    atBottom.current = true;
    stickToBottom();
  }, [jump, stickToBottom]);
  useEffect(() => {
    if (!ref.current) return;
    const resized = new ResizeObserver(stickToBottom);
    resized.observe(ref.current);
    return () => resized.disconnect();
  }, [stickToBottom]);
  return (
    <div
      ref={ref}
      className="ms-chat-log"
      onScroll={(e) => {
        // Only a scroll up leaves the bottom: the event for one down to it can come after the log has
        // shrunk again (the composer growing as you type), short of a bottom that has moved on.
        const log = e.currentTarget;
        const up = log.scrollTop < top.current;
        top.current = log.scrollTop;
        atBottom.current = log.scrollHeight - log.scrollTop - log.clientHeight < 1 || (atBottom.current && !up);
      }}
    >
      <div className="ms-chat-column">{children}</div>
    </div>
  );
}
