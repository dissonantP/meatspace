import {
  type AgentCrash,
  type acp,
  asks,
  type ChatItem,
  type DeliveredEntry,
  FROM_AGENTS,
  inboxEntryOf,
  type PermissionItem,
  plainReply,
  type QuestionItem,
  REPLACES_EARLIER,
  type SpaceInboxEntry,
  segments,
  splitBriefings,
  withoutMarkers,
} from "@meatspace/shared";
import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { ConversationMode } from "../conversation/ConversationMode";
import { markOf as readFrom } from "../conversation/news";
import { useSpeechAvailable } from "../conversation/useSpeechAvailable";
import { linkedParts } from "../linked/address";
import { hostOf, isMeatspaceHost } from "../meatspaceHost";
import { DraftContext, draftStore } from "../replies/draft";
import { useReplyTheme } from "../replies/store";
import { useSessionStream } from "../sessionStream";
import type { Space } from "../spaces/spaces";
import { Glyph, IconButton } from "../ui/Icon";
import { useImageLinks } from "../ui/imageLinks";
import { Markdown } from "../ui/Markdown";
import { StateIndicator } from "../ui/State";
import { LoadingState } from "../ui/StatePatterns";
import { AgentTurn, useCollapseAgentCalls } from "./AgentTurn";
import { attachmentsOf, IMAGE } from "./attachments";
import { BackgroundWork } from "./BackgroundWork";
import { Composer } from "./Composer";
import { CrashCard } from "./CrashCard";
import { loadDraftText } from "./drafts";
import { ImageViewer, Thumb } from "./ImageViewer";
import { BriefingRow, InboxRow, InboxText, previewOf } from "./InboxRow";
import { nameInPrompt, senderName, senderSpace } from "./inboxEntries";
import { LoginCard } from "./LoginCard";
import { SpaceOf } from "./MeatspaceCallView";
import { isOpen, markOf, PermissionCard } from "./PermissionCard";
import { Plan } from "./Plan";
import { type PendingMessage, usePendingMessages } from "./pendingMessages";
import { QuestionCard } from "./QuestionCard";
import { Queue, type QueueProps } from "./Queue";
import { answeredText, isOpen as isWaiting } from "./questionForm";
import { listedTaskIds, SessionWorkList, useSessionWork } from "./SessionWorkList";
import { type Anchor, capture, restore } from "./scrollAnchor";
import { Thought } from "./Thought";
import { ToolGroup, useCollapseToolCalls } from "./ToolGroup";
import { type ToolCallItem, ToolRow } from "./ToolRow";
import { Time, TimeSpace, useShowTimestamps } from "./timestamps";
import { type RunTurn, runParts } from "./updates";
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
    <SpaceOf value={props.spaceOf}>
      <ImageViewer space={props.space.id} folder={props.space.folder}>
        <ChatTab {...props} />
      </ImageViewer>
    </SpaceOf>
  );
}

type ChatProps = {
  space: Space;
  onChange: () => Promise<void>;
  /** What shows at the end of the log, after what's in the chat, which it's given so as not to repeat it. */
  tail?: (items: ChatItem[], queue: SpaceInboxEntry[]) => ReactNode;
} & Pick<QueueProps, "spaceOf" | "routeTo">;

function ChatTab({ space, onChange, spaceOf, routeTo, tail }: ChatProps) {
  const url = space.agentId && `/api/spaces/${encodeURIComponent(space.id)}/agent/events`;
  const [generation, setGeneration] = useState(0);
  // A new conversation's agent gets a stream of its own.
  const { session, items, commands, queue, delivered } = useSessionStream(url, `${space.agentId}:${generation}`);
  // Only the newest runs are drawn at first; the rest come as you scroll up to them.
  const [collapse] = useCollapseToolCalls();
  const [stamps] = useShowTimestamps();
  const [collapseAgents] = useCollapseAgentCalls();
  // When a turn began: the time of its first item, by its position (`Run.at`); nothing while timestamps are off.
  const timeOf = (at: string) => (stamps ? items[Number.parseInt(at, 10)]?.at : undefined);
  // The message box's text, which an option in a reply fills.
  const [draft] = useState(() => draftStore(loadDraftText(space.id)));
  const [showing, setShowing] = useState(RUNS);
  const chatItems = useMemo(() => items.map(({ item }) => item), [items]);
  const all = useMemo(() => runsOf(shownItems(chatItems, delivered)), [chatItems, delivered]);
  const showMore = useCallback(() => setShowing((n) => n + RUNS), []);
  // While you're scrolled up, the oldest drawn run stays drawn, however many come in after it.
  const [held, setHeld] = useState<{ space: string; position: number }>();
  const from = held?.space === space.id ? all.findIndex((run) => positionOf(run) >= held.position) : -1;
  const newest = Math.max(0, all.length - showing);
  const earlier = from < 0 ? newest : Math.min(from, newest);
  const oldest = useRef<number>(undefined);
  oldest.current = all[earlier] && positionOf(all[earlier]);
  const follows = useCallback(
    (following: boolean) => {
      const position = oldest.current;
      setHeld(following || position === undefined ? undefined : { space: space.id, position });
    },
    [space.id],
  );
  const attachments = useAttachments(space.id);
  const sent = usePendingMessages(chatItems, queue);
  // `delivered` too: who sent an entry can come after it, which opens its message.
  const followed = useMemo(() => [items, delivered, sent.pending], [items, delivered, sent.pending]);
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
  const busy = session?.state === "running" || !!session?.ownTurn || !!session?.background;
  const running = state === "running";
  const blocks = useMemo(
    () => blocksOf(turnsOf(all), collapse, working, running, collapseAgents),
    [all, collapse, working, running, collapseAgents],
  );
  const drawn = drawnBlocks(blocks, earlier ? positionOf(all[earlier] as Run) : 0);
  // The wait ends the turn it's for: the running one, or your message still on its way.
  const runningBlock = state === "running" ? drawn.at(-1) : undefined;
  const sendingMessage = runningBlock ? undefined : inLog.findLast((m) => m.status === "sending");
  const workingRow = working && (
    <div className="ms-chat-working" role="status">
      <StateIndicator state="working" label={workingLabel(state, sending)} />
    </div>
  );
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
      {/* Another space's chat opens at its bottom, wherever you were in this one. */}
      <DraftContext value={draft}>
        <Log key={space.id} follow={followed} jump={sentCount} onFollowing={follows}>
          {/* Turns as one row are short: a new one each time, to ask again if what came in left it in view. */}
          {earlier > 0 && <Earlier key={collapseAgents ? earlier : "earlier"} onVisible={showMore} />}
          {drawn.map((block) => {
            const render = (run: Run, answer?: boolean) => (
              <RunView
                key={run.at}
                run={run}
                answer={answer}
                streaming={state === "running" && run === all.at(-1)}
                spaceId={space.id}
                spaceOf={spaceOf}
              />
            );
            const renderPart = (part: Part): ReactNode => {
              if (part.run) return render(part.run, part.answer);
              if (part.received) {
                const { opener, parts, inRun } = part.received;
                const kind = opener.entry?.kind;
                return (
                  <AgentTurn
                    key={part.key}
                    name={inRun ? nameOf(opener.entry, spaceOf) : rowName(opener, spaceOf)}
                    {...(inRun && { preview: previewOf(kind, opener.text) })}
                  >
                    {parts.map((p) =>
                      // In a run the row says who it's from, so the message needs no header of its own.
                      inRun && p.run?.rows?.[0]?.item === opener ? (
                        <InboxText key={p.at} kind={kind} text={opener.text} />
                      ) : (
                        renderPart(p)
                      ),
                    )}
                  </AgentTurn>
                );
              }
              return (
                <ToolGroup key={part.key} count={part.steps.length}>
                  {part.steps.map((run) => render(run))}
                </ToolGroup>
              );
            };
            return (
              <Fragment key={block.key}>
                <section className={block.aside ? "ms-chat-turn ms-chat-turn-aside" : "ms-chat-turn"}>
                  <Time at={timeOf(block.key)} />
                  {block.parts.map(renderPart)}
                  {block === runningBlock && workingRow}
                </section>
              </Fragment>
            );
          })}
          {inLog.map((m) => (
            <PendingRow
              key={m.key}
              message={m}
              // The line its time will be on, so it doesn't push the message down when it comes.
              stamped={stamps}
              onRetry={() => sent.retry(m)}
              onDismiss={() => sent.dismiss(m.key)}
            >
              {m === sendingMessage && workingRow}
            </PendingRow>
          ))}
          {tail?.(chatItems, queue)}
          {firstContext && (
            <div className="ms-chat-context">
              <div className="ms-chat-context-label">Context, sent with your first message</div>
              {firstContext}
            </div>
          )}
          {url && !session && <LoadingState />}
          {!runningBlock && !sendingMessage && workingRow}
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
      </DraftContext>
      <Composer
        draft={draft}
        spaceId={space.id}
        name={space.name}
        busy={busy}
        session={session}
        commands={commands}
        remote={!!linkedParts(space.id) || !isMeatspaceHost(hostOf(space))}
        attachments={attachments}
        disabled={down}
        // Not before the chat is here, or all of it would pass for new and be read out.
        onTalk={
          speech && !linkedParts(space.id) && (!url || session)
            ? () => setTalking({ mark: readFrom(items) })
            : undefined
        }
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
type InboxItem = {
  kind: "inbox";
  entry?: DeliveredEntry;
  text: string;
  midTurn?: boolean;
  /** Who the prompt it went as says it's from, for when its space isn't listed. */
  from?: string | undefined;
  /** The prompt said the reply to it stands in for the earlier ones. */
  told?: boolean;
};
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
  | {
      at: string;
      message: Message;
      /** An answer to a question, given while the agent's turn went on. */
      midTurn?: boolean;
      rows?: never;
      plan?: never;
      permission?: never;
      question?: never;
    }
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
          midTurn: item.steering,
          from: nameInPrompt(text),
          told: text.slice(0, text.indexOf("\n\n")).includes(REPLACES_EARLIER),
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
const isFromAgent = (turn: Run[]) => FROM_AGENTS.has(openerOf(turn)?.entry?.kind);

/**
 * A piece of a turn: a run, the turn's steps as one row, or another's turn as one row (`received`). `answer` if it's
 * the last thing written to you in a turn that has ended.
 */
type Part = { at: string; answer?: boolean } & (
  | { run: Run; key?: never; steps?: never; received?: never }
  | { key: string; steps: Run[]; run?: never; received?: never }
  | { key: string; received: Received; run?: never; steps?: never }
);

/** Another agent's turn as one row: the entry that started it, and what's inside. */
type Received = { opener: InboxItem; parts: Part[]; inRun?: boolean };

/** The runs a turn's pieces hold. */
const partRuns = (parts: Part[]): Run[] => parts.flatMap((p) => (p.run ? [p.run] : (p.steps ?? [])));

/**
 * A turn, or the run of turns others started with nothing from you between them (task 547). `aside` if something other
 * than you started it (another agent, a script, a schedule): a group of its own.
 */
export type Block = { key: string; aside: boolean; parts: Part[] };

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

/** Whether a turn began while the one before it was still going, so that one has no answer of its own. */
const cutsIn = (turn: Run[] | undefined) =>
  !!turn?.some((run) => run.message && (run.midTurn || run.message.steering)) || !!(turn && openerOf(turn)?.midTurn);

/** Where the run that begins at `n` ends: after the turns that were told they go on with it, or steered into it. */
function runEnd(turns: Run[][], n: number) {
  let end = n + 1;
  if (!openerOf(turns[n] as Run[])) return end;
  const goesOn = (opener: InboxItem | undefined) => !!(opener?.told || opener?.midTurn);
  while (end < turns.length && goesOn(openerOf(turns[end] as Run[]))) end++;
  return end;
}

/**
 * The turns as drawn: each a block, but a run of turns others started since you last wrote is one, a row per
 * message over what they left for you (see runParts). While the agent is `running`, the last turn has no answer yet:
 * nobody knows which of its texts is the last. With `collapseAgents`, a turn another agent started is one row also
 * when it's on its own.
 */
export function blocksOf(
  turns: Run[][],
  collapse: boolean,
  working: boolean,
  running = working,
  collapseAgents = false,
): Block[] {
  const draw = (turn: Run[], n: number, asRow: boolean): Part[] => {
    const fromAgent = isFromAgent(turn);
    const opener = openerOf(turn);
    const live = working && n === turns.length - 1;
    // Judged on the whole turn: what's folded inside its row is only a part of it.
    const aside = asideIn(turn, fromAgent || asRow);
    const fold = (runs: Run[]) => (collapse ? foldTurn(runs, aside, live) : unfolded(runs));
    const parts = asRow && opener ? receivedParts(turn, opener, aside, fold) : partsOf(fold(turn));
    const ended = n === turns.length - 1 ? !running : !cutsIn(turns[n + 1]);
    const answer = ended && parts.findLast((p) => p.run && isAgentText(p.run));
    if (answer) answer.answer = true;
    // A reply a later turn has joined keeps its bubble.
    for (const p of parts) if (p.run?.message?.reply && isAgentText(p.run)) p.answer = true;
    return parts;
  };
  const blocks: Block[] = [];
  for (let n = 0; n < turns.length; ) {
    const first = turns[n] as Run[];
    const end = runEnd(turns, n);
    const opener = openerOf(first);
    const parts =
      end - n === 1
        ? draw(first, n, collapseAgents && isFromAgent(first))
        : runParts(
            turns.slice(n, end).map((turn, i): RunTurn<Part> => {
              const [row, ...outside] = draw(turn, n + i, true) as [Part, ...Part[]];
              if (row.received) row.received.inRun = true;
              return { told: !!openerOf(turn)?.told, row, outside };
            }),
            (p) => !!p.run && isAgentText(p.run),
            (p) => !!p.run?.message?.whole,
          );
    blocks.push({ key: `${first[0]?.at}`, aside: !!opener && opener.entry?.kind !== "user", parts });
    n = end;
  }
  return blocks;
}

/** A folded turn as its pieces. */
function partsOf({ head, body }: Folded): Part[] {
  const part = (run: Run): Part => ({ at: run.at, run });
  const parts = head.map(part);
  for (const piece of body) {
    if (!Array.isArray(piece)) parts.push(part(piece));
    else if (piece[0]) parts.push({ at: piece[0].at, key: `steps-${piece[0].at}`, steps: piece });
  }
  return parts;
}

/**
 * Another agent's turn as one row, then what's for you, each in its order: the agent's reply and anything it
 * asks, cards waiting on you and notices. Inside the row is the rest, folded as any turn is.
 */
function receivedParts(
  turn: Run[],
  opener: InboxItem,
  aside: (run: Run) => boolean,
  fold: (runs: Run[]) => Folded,
): Part[] {
  const head = headOf(turn);
  const after = turn.slice(head.length);
  const forYou = (run: Run) => !aside(run) && (isAgentText(run) || isCard(run));
  const rest = after.flatMap((run): Run[] => {
    if (!run.rows) return forYou(run) ? [] : [run];
    const rows = run.rows.filter((row) => !isWarning(row.item));
    return rows.length ? [{ ...run, rows }] : [];
  });
  const outside = rowByRow(after).filter((run) => forYou(run) || (run.rows && isWarning(run.rows[0]?.item)));
  const at = `${turn[0]?.at}`;
  const received = { opener, parts: partsOf(fold([...head, ...rest])) };
  return [{ at, key: `received-${at}`, received }, ...outside.map((run): Part => ({ at: run.at, run }))];
}

/** A notice you should see, e.g. that the turn was cut off; a finished compaction is only a step. */
const isWarning = (item: RowItem | undefined) => item?.kind === "notice" && item.notice.title !== "Compacted";

/** Where a run is in the chat. Briefings and the entry they were on top of share one. */
const positionOf = (run: Run) => Number.parseInt(run.at, 10);

/** The blocks from position `from` on. A block keeps its key while more of it comes in above, so opened rows stay open. */
export function drawnBlocks(blocks: Block[], from: number): Block[] {
  const isDrawn = (run: Run) => positionOf(run) >= from;
  return blocks.flatMap((block) => {
    const parts = block.parts.flatMap((part): Part[] => {
      if (part.run) return isDrawn(part.run) ? [part] : [];
      // Another agent's turn is one thing, drawn whole.
      if (part.received) return partRuns(part.received.parts).some(isDrawn) ? [part] : [];
      const steps = part.steps.filter(isDrawn);
      return steps[0] ? [{ ...part, at: steps[0].at, steps }] : [];
    });
    return parts.length ? [{ ...block, parts }] : [];
  });
}

/** A turn after its opening: runs shown, and the stretches between them that are folded into a row of steps. */
type Folded = { head: Run[]; body: (Run | Run[])[] };

/**
 * A turn with its steps folded, each stretch where it happened. Shown: everything the agent wrote that's for
 * you. While the turn runs, its current step (the last run's last row) stays shown and folds away once the
 * next step starts; a card waiting on you never folds.
 */
function foldTurn(turn: Run[], aside: (run: Run) => boolean, live: boolean): Folded {
  const head = headOf(turn);
  const after = rowByRow(turn.slice(head.length));
  const body: Folded["body"] = [];
  for (const [i, run] of after.entries()) {
    const shown = !aside(run) && (isAgentText(run) || isCard(run) || (live && i === after.length - 1));
    const last = body.at(-1);
    if (shown) body.push(run);
    else if (Array.isArray(last)) last.push(run);
    else body.push([run]);
  }
  return { head, body };
}

/** Runs of rows split into one per row. */
const rowByRow = (runs: Run[]): Run[] =>
  runs.flatMap((run): Run[] => (run.rows ? run.rows.map((row) => ({ ...run, at: row.at, rows: [row] })) : [run]));

const isAgentText = (run: Run) => run.message?.role === "agent";

/**
 * Which of a turn's runs aren't for you: in one another agent started, what was written along the way. Its last
 * text is the reply, as is one that ended a turn since joined to it (`reply`), and a question is for you too.
 */
function asideIn(turn: Run[], fromAgent: boolean): (run: Run) => boolean {
  const last = turn.findLast(isAgentText);
  return (run) =>
    fromAgent &&
    run !== last &&
    isAgentText(run) &&
    !(run.message as Message).reply &&
    !asks(textOf((run.message as Message).content));
}

/** A turn with its steps left as they are. */
const unfolded = (turn: Run[]): Folded => {
  const head = headOf(turn);
  return { head, body: turn.slice(head.length) };
};

const isCard = (run: Run) => !!(run.permission || run.question);

function RunView({
  run,
  answer,
  streaming,
  spaceId,
  spaceOf,
}: { run: Run; answer?: boolean; streaming: boolean; spaceId: string } & Pick<QueueProps, "spaceOf">) {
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
      steering={run.message.steering}
      streaming={streaming}
      answer={answer}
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
      if (text)
        runs.push({ at, midTurn: true, message: { kind: "message", role: "user", content: [{ type: "text", text }] } });
    }
  }
  return runs;
}
const hasText = (item: Extract<ChatItem, { kind: "message" }>) =>
  (item.role === "user" ? textOf(item.content) : withoutMarkers(textOf(item.content))).trim() !== "";
/** A message with text. */
export const isMessage = (item: Shown): item is Message =>
  item.kind === "message" && (item.role === "user" || item.role === "agent") && hasText(item);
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
      return <InboxRow kind={item.entry?.kind} name={nameOf(item.entry, spaceOf)} text={item.text} />;
    case "briefing":
      return <BriefingRow briefing={item.text} />;
    case "notice":
      return <p className="ms-chat-notice">{item.notice.title}</p>;
    default:
      return <Thought text={plainReply(textOf(item.content))} />;
  }
}

/** Who an inbox row says its entry is: another agent's message says whom it's from. */
function nameOf(entry: DeliveredEntry | undefined, spaceOf: QueueProps["spaceOf"]) {
  if (!entry) return "Meatspace";
  if (entry.kind === "linked") return `From ${senderName(entry, spaceOf)}`;
  if (!FROM_AGENTS.has(entry.kind)) return senderName(entry, spaceOf);
  return `From ${senderSpace(entry, spaceOf)?.name ?? "another agent"}`;
}

/** What a turn's row is called: whom the message is from, or for what no agent sent, its own name. */
function rowName({ entry, from }: InboxItem, spaceOf: QueueProps["spaceOf"]) {
  if (entry && !FROM_AGENTS.has(entry.kind)) return `Received from ${nameOf(entry, spaceOf)}`;
  return `Received message from ${(entry && senderSpace(entry, spaceOf)?.name) ?? from ?? "another agent"}`;
}

const textOf = (blocks: acp.ContentBlock[]) => blocks.map((b) => (b.type === "text" ? b.text : "")).join("");

/** An agent's reply as Markdown; your message as a bubble of its plain text, then a line per attached file. */
export const Message = memo(function Message({
  by,
  text,
  steering,
  streaming,
  answer,
}: {
  by: Message["role"];
  text: string;
  /** Sent into the turn that was running. */
  steering?: boolean;
  /** Still coming in. */
  streaming?: boolean;
  /** The turn's final reply, in a bubble. */
  answer?: boolean;
}) {
  const links = useImageLinks();
  const theme = useReplyTheme();
  if (by === "agent") {
    const said = withoutMarkers(text);
    const hasParts = said.includes("openui") && segments(said).some((s) => "source" in s);
    return (
      <>
        <Markdown
          text={said}
          // ms-sheet: the scheme's colors as they read on the sheet (appearance/look.ts).
          // The sheet is today's look; another theme gives the answer its own (replies/themes.css).
          className={[
            "ms-chat-agent",
            answer && "ms-chat-answer",
            answer && theme === "now" && "ms-sheet",
            hasParts && "ms-has-parts",
          ]
            .filter(Boolean)
            .join(" ")}
          styled
          streaming={streaming}
        />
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
  stamped,
  onRetry,
  onDismiss,
  children,
}: {
  children?: ReactNode;
  message: PendingMessage;
  stamped: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const failed = message.status === "failed";
  return (
    <div className="ms-chat-pending" aria-busy={!failed}>
      {stamped && !failed && <TimeSpace />}
      <Message by="user" text={message.text} />
      {failed && (
        <div className="ms-chat-pending-failed" role="alert">
          <span>Not sent: {message.error}</span>
          <IconButton name="reset" label="Retry" className="ghost" onClick={onRetry} />
          <IconButton name="x" label="Dismiss" className="ghost" onClick={onDismiss} />
        </div>
      )}
      {children}
    </div>
  );
}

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
 * `follow` changes (and always when `jump` does) and as it shrinks (a phone's keyboard opening, the composer
 * growing), unless you've scrolled up: then what you're looking at stays where it is, whatever changes.
 * `onFollowing` hears when you leave the bottom and come back.
 */
function Log({
  follow,
  jump,
  onFollowing,
  children,
}: {
  follow?: unknown;
  jump: number;
  onFollowing: (following: boolean) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const anchor = useRef<Anchor>(undefined);
  const top = useRef(0);
  const setAtBottom = useCallback(
    (at: boolean) => {
      const log = ref.current;
      if (!log || atBottom.current === at) return;
      atBottom.current = at;
      // For what scrolls the log itself (a question card opening).
      log.dataset.following = String(at);
      onFollowing(at);
    },
    [onFollowing],
  );
  /** After anything changed: back to what you were looking at, if scrolled up, and mark what's in view now. */
  const hold = useCallback(() => {
    const log = ref.current;
    if (!log) return;
    if (atBottom.current) return;
    // `top` moves only by what's restored here, so a scroll whose event hasn't come still shows its direction.
    const before = log.scrollTop;
    if (anchor.current) restore(log, anchor.current);
    top.current += log.scrollTop - before;
    anchor.current = capture(log);
  }, []);
  const stickToBottom = useCallback(() => {
    const log = ref.current;
    if (!log || !atBottom.current) return;
    log.scrollTop = log.scrollHeight;
    top.current = log.scrollTop;
  }, []);
  useLayoutEffect(hold);
  useLayoutEffect(() => {
    void follow;
    stickToBottom();
  }, [follow, stickToBottom]);
  // Sending a message scrolls to it, whatever you were looking at.
  useLayoutEffect(() => {
    if (!jump) return;
    setAtBottom(true);
    anchor.current = undefined;
    stickToBottom();
  }, [jump, setAtBottom, stickToBottom]);
  useEffect(() => {
    const log = ref.current;
    if (!log?.firstElementChild) return;
    const resized = new ResizeObserver(() => {
      hold();
      stickToBottom();
    });
    resized.observe(log);
    resized.observe(log.firstElementChild);
    // What changes inside without the log rendering (a row opening), or without changing its height.
    const changed = new MutationObserver(hold);
    changed.observe(log, { subtree: true, childList: true, characterData: true, attributes: true });
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, [hold, stickToBottom]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: only watches what a click inside did
    <div
      ref={ref}
      className="ms-chat-log"
      onClick={() => {
        // Opening something can leave the bottom without scrolling.
        requestAnimationFrame(() => {
          if (!ref.current || isAtBottom(ref.current)) return;
          setAtBottom(false);
          hold();
        });
      }}
      onScroll={(e) => {
        // Only a scroll up leaves the bottom: the event for one down to it can come after the log has
        // shrunk again (the composer growing as you type), short of a bottom that has moved on. And only
        // a scroll down comes back to it: content shrinking pulls the scroll up to the new end.
        const log = e.currentTarget;
        const up = log.scrollTop < top.current;
        top.current = log.scrollTop;
        if (up && !isAtBottom(log)) setAtBottom(false);
        else if (!up && isAtBottom(log)) setAtBottom(true);
        anchor.current = atBottom.current ? undefined : capture(log);
      }}
    >
      <div className="ms-chat-column">{children}</div>
    </div>
  );
}

const isAtBottom = (log: HTMLElement) => log.scrollHeight - log.scrollTop - log.clientHeight < 1;
