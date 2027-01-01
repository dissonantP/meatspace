import { z } from "zod";
import { InboxKind } from "./inbox";

/**
 * The activity log: everything agents do, as our own small event set rather than raw ACP
 * updates, so the log outlives ACP version bumps. Bump ACTIVITY_VERSION when an event's meaning
 * changes; adding a type or an optional field doesn't need it.
 */
export const ACTIVITY_VERSION = 1;

/** What a tool call was given or produced, cut short when long (Claude's transcript has it all). */
const Summary = z.string();

/** The event-specific part of an activity event. */
export const ActivityPayload = z.discriminatedUnion("type", [
  /** `role`: the role it was started as, and that role's version. */
  z.object({
    type: z.literal("session_created"),
    cwd: z.string(),
    role: z.object({ id: z.string(), version: z.string() }).optional(),
    /** The machine it runs on, if it isn't Meatspace's own. */
    host: z.string().optional(),
    spaceId: z.string().optional(),
  }),
  /** Opened from its transcript (after a restart or a crash). */
  z.object({ type: z.literal("session_loaded") }),
  /**
   * It's created or loaded, with its mode, model and thinking level put back, in the holder `holder` (the server's
   * agents/holder): a server that finds it there still takes it over as it is. `setup`: which tools, hooks and
   * instructions it has, to compare with those a later server would give it.
   */
  z.object({ type: z.literal("session_ready"), holder: z.string(), setup: z.string().optional() }),
  /**
   * Put to sleep: its Claude process was stopped, after no input for a while or (`update`) for a new version of what
   * runs it, which loses a wakeup it had set.
   */
  z.object({ type: z.literal("session_slept"), update: z.literal(true).optional() }),
  /** Loaded again from its transcript after sleeping (by a wake or a prompt). */
  z.object({ type: z.literal("session_woken") }),
  /** Ended by the user: its process was stopped and it was forgotten. */
  z.object({
    type: z.literal("session_ended"),
    /** The machine it ran on then, if it isn't Meatspace's own: it may have moved since it was created. */
    host: z.string().optional(),
    spaceId: z.string().optional(),
  }),
  /** Its agent process died. */
  z.object({ type: z.literal("session_crashed"), reason: z.string() }),
  /**
   * `steering`: sent into the turn that was running, not as a turn of its own. `answersUser`: the user
   * sent it (or it carries on a turn of theirs), so the reply always shows.
   * `byAgent`: another agent did. `wrote`: what the user wrote or did, if they sent it, without what Meatspace put on top;
   * prompts logged before 2026-12-26 don't have it. `fromUser`, `update`, `fast`: what its turn was started for (see
   * PromptedFor in server/src/agents/turn.ts), not logged before 436. `command`: the id its command to the holder has.
   * `entry`: the inbox entry it delivers. `conversation`: said in conversation mode, which the agent is told.
   */
  z.object({
    type: z.literal("prompt"),
    text: z.string(),
    steering: z.boolean().optional(),
    answersUser: z.boolean().optional(),
    byAgent: z.boolean().optional(),
    wrote: z.string().optional(),
    fromUser: z.boolean().optional(),
    update: z.boolean().optional(),
    fast: z.boolean().optional(),
    command: z.string().optional(),
    entry: z.string().optional(),
    conversation: z.boolean().optional(),
  }),
  /**
   * Something is about to be sent into the running turn. Then comes the `prompt` with `steering` and the same `command`
   * if the agent took it, or a `steer_refused`; with neither, the server stopped before it knew. `about`: the request
   * it's for (TurnAbout in server/src/agents/manager.ts).
   */
  z.object({
    type: z.literal("steer_sent"),
    command: z.string(),
    text: z.string(),
    entry: z.string().optional(),
    answersUser: z.boolean().optional(),
    wrote: z.string().optional(),
    conversation: z.boolean().optional(),
    about: z
      .object({ request: z.string().optional(), title: z.string().optional(), fromHost: z.string().optional() })
      .optional(),
  }),
  z.object({ type: z.literal("steer_refused"), command: z.string() }),
  /** A whole agent message or thought (streamed chunks merged). Non-text blocks show as `[type]`. */
  z.object({ type: z.literal("message"), role: z.enum(["agent", "thought"]), text: z.string() }),
  /** A turn ended, with ACP's stop reason. */
  z.object({ type: z.literal("turn_end"), stopReason: z.string() }),
  /** The agent started a turn by itself, as its hook said. The log may say no more of it than this and its `turn_over`. */
  z.object({ type: z.literal("own_turn") }),
  /** The turn is over though the agent didn't say so with a `turn_end`: the prompt failed, or the turn had only a hook. */
  z.object({ type: z.literal("turn_over") }),
  /** The agent's context was compacted: it may no longer have what it last wrote word for word. */
  z.object({ type: z.literal("compacted") }),
  /**
   * A turn's end is about to set off what waits for it (reports, notifications, held messages), and has. With only the
   * first, the server ended in between, and the next one does it again. `replied`: the turn wrote a reply.
   */
  z.object({
    type: z.literal("turn_telling"),
    stopReason: z.string(),
    fromUser: z.boolean(),
    update: z.boolean(),
    quiet: z.literal(true).optional(),
    by: z.enum(["user", "agent"]).optional(),
    needs: z.enum(["you", "nothing"]).optional(),
    replied: z.boolean().optional(),
  }),
  z.object({ type: z.literal("turn_told") }),
  /** The agent has itself woken later, at `at`: until then its process has to stay. `lost`: it won't be, and is told so. */
  z.object({ type: z.literal("wakeup_set"), at: z.string(), lost: z.literal(true).optional() }),
  /** The last prompt, which failed for an expired login, runs again; its fields are as the prompt's. */
  z.object({
    type: z.literal("turn_retry"),
    fromUser: z.boolean(),
    update: z.boolean(),
    command: z.string().optional(),
  }),
  /**
   * Background work (a command run in the background, a Monitor, a wakeup): started (`running`, with
   * what it is) or ended. `lost`: a restart killed it, and the resumed agent was told.
   */
  z.object({
    type: z.literal("background_task"),
    taskId: z.string(),
    state: z.enum(["running", "completed", "failed", "stopped", "lost"]),
    taskType: z.string().optional(),
    description: z.string().optional(),
    /** A `stopped` that the user asked for (Stop on an idle session), as opposed to the agent reporting one. */
    byUser: z.boolean().optional(),
    /** The background agent that a launch started, or resumed. */
    agentId: z.string().optional(),
  }),
  /** Meatspace began to stop: whatever background work ends after this was killed by the stop, not finished. */
  z.object({ type: z.literal("server_stopping") }),
  /** A tool call started, or its status changed; `output` once it has some. */
  z.object({
    type: z.literal("tool_call"),
    toolCallId: z.string(),
    name: z.string().optional(),
    title: z.string().optional(),
    kind: z.string().optional(),
    status: z.string().optional(),
    input: Summary.optional(),
    output: Summary.optional(),
  }),
  z.object({
    type: z.literal("permission_request"),
    requestId: z.string(),
    toolCallId: z.string(),
    title: z.string().optional(),
    options: z.array(z.object({ optionId: z.string(), name: z.string() })),
  }),
  /** `optionId` is the chosen option; absent if it was cancelled. */
  z.object({ type: z.literal("permission_answer"), requestId: z.string(), optionId: z.string().optional() }),
  /**
   * `toolCallId`: the tool call that asked it, if the agent said (not logged before 053).
   * `requestedSchema`: the form's ACP schema, so an answered question shows asleep (not logged before 105).
   */
  z.object({
    type: z.literal("question_request"),
    requestId: z.string(),
    message: z.string(),
    toolCallId: z.string().optional(),
    requestedSchema: z.record(z.string(), z.unknown()).optional(),
  }),
  /** `content` (on accept) is the answer as JSON, cut short when long. */
  z.object({
    type: z.literal("question_answer"),
    requestId: z.string(),
    action: z.enum(["accept", "decline", "cancel"]),
    content: Summary.optional(),
  }),
  /** `by`: `client` when we set it (through the API, or at start), `agent` when the agent changed it. */
  z.object({ type: z.literal("mode_change"), modeId: z.string(), by: z.enum(["client", "agent"]) }),
  /** An inbox entry was delivered to the session as a prompt; `from` is the sending session, null for Meatspace itself. */
  z.object({
    type: z.literal("inbox_delivered"),
    entryId: z.string(),
    kind: InboxKind,
    from: z.string().nullable(),
  }),
  z.object({ type: z.literal("error"), message: z.string() }),
  /** The agent marked its own space as needing the user. */
  z.object({ type: z.literal("needs_you") }),
  /** An inbox entry waits because the agent's host couldn't be reached; it's delivered when the host is back. */
  z.object({ type: z.literal("inbox_waiting"), host: z.string(), reason: z.string() }),
  /** A scheduled task's run started (in the task's own log, `task-<id>`): on its schedule or run now. */
  z.object({
    type: z.literal("task_run_started"),
    trigger: z.enum(["schedule", "now"]),
    /** The inbox entry of its prompt, if it has one: the turn that delivers it is the run's. */
    entry: z.string().optional(),
  }),
  /**
   * A task's run ended: `ok`, `failed`, or `skipped` (it was due while a run was still going; no
   * start goes with it). `prompted` is the session a prompt went to; `output` is its reply or the
   * process's output, cut short when long.
   */
  z.object({
    type: z.literal("task_run_ended"),
    outcome: z.enum(["ok", "failed", "skipped"]),
    prompted: z.string().optional(),
    exitCode: z.number().int().nullable().optional(),
    /** The other machine a command's output and error came from. */
    fromHost: z.string().optional(),
    output: Summary.optional(),
    error: z.string().optional(),
  }),
]);
export type ActivityPayload = z.infer<typeof ActivityPayload>;

/**
 * One line of a session's log. `seq` counts from 1 per session and `pos` from 1 across the whole
 * log, both in the order events were written; `ts` is when (by the server's clock).
 */
export const ActivityEvent = z.intersection(
  z.object({
    v: z.number().int(),
    sessionId: z.string(),
    seq: z.number().int().min(1),
    pos: z.number().int().min(1),
    ts: z.iso.datetime(),
    /**
     * What it came from, if an agent said it: event `n` of the session in the process that holds the agents (the
     * server's agents/holder). `more`: the next line is from the same event; without that one, neither counts.
     */
    event: z.object({ holder: z.string(), n: z.number().int(), more: z.literal(true).optional() }).optional(),
  }),
  ActivityPayload,
);
export type ActivityEvent = z.infer<typeof ActivityEvent>;

/**
 * A page of events; pass `next` back as `after` for the ones after it. It's the last `seq` for one
 * session's events, the last `pos` for the merged feed.
 */
export const ActivityPage = z.object({ events: z.array(ActivityEvent), next: z.number().int().min(0) });
export type ActivityPage = z.infer<typeof ActivityPage>;
