import type * as acp from "@agentclientprotocol/sdk";
import { z } from "zod";
import { DeliveredEntry, SpaceInboxEntry } from "./inbox";
import { HttpsOrigin } from "./origin";
import { RoleId } from "./roles";
import { AbsolutePath, SpaceId } from "./spaces";

/** The pinned ACP protocol types, for the web, which gets ACP values as they are. */
export type * as acp from "@agentclientprotocol/sdk";

/**
 * An ACP value passed through to the web as is. The server's ACP SDK has already validated it
 * against the pinned protocol schema, so here we only check its shape is an object.
 */
const acpValue = <T>() => z.custom<T>((v) => typeof v === "object" && v !== null);

/**
 * The machine a stored record that names no host is on, and the id of the machine Meatspace runs on unless its settings
 * name another (`runsOn`). It's an id like any other: which machine runs Meatspace is asked of the server.
 */
export const DEFAULT_HOST = "local";

/** A host agents run on, by its name in settings.json's `hosts`, or Meatspace's own machine by its id. */
export const HostId = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes");

/**
 * idle: ready for a prompt (or not loaded yet); running: a turn is in progress; asleep: put to
 * sleep after no input for a while, with no agent process (waking or a prompt loads it again);
 * dead: its agent process died.
 */
export const SessionState = z.enum(["idle", "running", "asleep", "dead"]);
export type SessionState = z.infer<typeof SessionState>;

/**
 * When a session's agent process died, and its exit code, or the signal that ended it, once it has
 * exited (the connection usually closes first, so they follow shortly).
 */
export const AgentCrash = z.object({
  at: z.iso.datetime(),
  exitCode: z.number().int().optional(),
  signal: z.string().optional(),
});
export type AgentCrash = z.infer<typeof AgentCrash>;

export const SessionModel = z.object({
  current: z.string(),
  options: z.array(z.object({ value: z.string(), name: z.string(), description: z.string().optional() })),
});
export type SessionModel = z.infer<typeof SessionModel>;

/**
 * The user's answer to a structured question (an ACP form elicitation). `content` must match the
 * question's `requestedSchema`; the server checks it.
 */
export const QuestionAnswer = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("accept"),
    content: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])),
  }),
  z.object({ action: z.literal("decline") }),
  z.object({ action: z.literal("cancel") }),
]);
export type QuestionAnswer = z.infer<typeof QuestionAnswer>;

/** A permission request; `outcome` is set once it's answered or cancelled. */
export const PermissionItem = z.object({
  kind: z.literal("permission"),
  requestId: z.string(),
  toolCall: acpValue<acp.ToolCallUpdate>(),
  options: z.array(acpValue<acp.PermissionOption>()),
  /** Who a linked Meatspace's address in the call names (see server/src/linked/linking.ts), to show in its place. */
  addressee: z.object({ address: z.string(), name: z.string() }).optional(),
  outcome: acpValue<acp.RequestPermissionOutcome>().optional(),
  /** It was never answered: Meatspace stopped while it waited, which cancelled it. */
  lost: z.boolean().optional(),
});
export type PermissionItem = z.infer<typeof PermissionItem>;

/**
 * A structured question (an ACP form elicitation, e.g. Claude's AskUserQuestion). `outcome` is
 * set once it's answered, declined or cancelled.
 */
export const QuestionItem = z.object({
  kind: z.literal("question"),
  requestId: z.string(),
  message: z.string(),
  requestedSchema: acpValue<acp.ElicitationSchema>(),
  toolCallId: z.string().optional(),
  outcome: QuestionAnswer.optional(),
  /** It was never answered: Meatspace stopped while it waited, which cancelled it. */
  lost: z.boolean().optional(),
});
export type QuestionItem = z.infer<typeof QuestionItem>;

/** What an agent waits on the user for: a permission request or a question still open. */
export const WaitingRequest = z.discriminatedUnion("kind", [PermissionItem, QuestionItem]);
export type WaitingRequest = z.infer<typeof WaitingRequest>;

export const AgentSession = z.object({
  /** The same as Claude's own session id. */
  id: z.string(),
  cwd: z.string(),
  title: z.string(),
  createdAt: z.iso.datetime(),
  /** When it was last sent a prompt, so the App can open the agent doing the work. */
  lastPromptAt: z.iso.datetime().optional(),
  state: SessionState,
  /** A turn Claude Code started by itself is under way, which `state` doesn't always show. */
  ownTurn: z.boolean().optional(),
  /** How many background tasks (a Monitor, a command run in the background) it has running: it waits on them while idle. */
  background: z.number().int().optional(),
  /** What those background tasks are, for the chat to list. */
  backgroundWork: z
    .array(z.object({ id: z.string(), type: z.string().optional(), description: z.string().optional() }))
    .optional(),
  /** Why the session is dead, or why waking it failed. */
  error: z.string().optional(),
  /** Set while it's dead because its agent process died. */
  crash: AgentCrash.optional(),
  /**
   * The permission mode it's in and the modes the agent offers (ACP session modes). Only known
   * while the session is loaded, and absent if the agent has no modes.
   */
  modes: acpValue<acp.SessionModeState>().optional(),
  /**
   * The Meatspace whose message has it in Ask mode until the user writes (or picks a mode), by the user's name for
   * the link.
   */
  askFrom: z.string().optional(),
  /** The models the agent offers and the one it's on. Like `modes`, only known while it's loaded. */
  model: SessionModel.optional(),
  /** The thinking levels (effort) the model offers and the one it's on; absent for a model without them. */
  effort: SessionModel.optional(),
  /** How full the agent's context window is (ACP `usage_update`): tokens in context out of the window's size. */
  context: z.object({ used: z.number(), size: z.number() }).optional(),
  /** The role the session started from, and that role's version then. */
  role: z.object({ id: RoleId, version: z.string() }).optional(),
  /** The space whose agent it is, if any: a space has at most one. */
  spaceId: SpaceId.optional(),
  /** The host it runs on, if it isn't this machine. */
  host: HostId.optional(),
  /** The agent CLI it runs on; left out for Claude Code. */
  cli: z.enum(["claude", "codex"]).optional(),
  /** What its first prompt carries from the conversation it took over from on another agent CLI. */
  handover: z.string().optional(),
  /**
   * Its host couldn't be reached the last time it was tried. Messages sent to it wait in its inbox
   * until the host is back.
   */
  offline: z.boolean().optional(),
  /**
   * Its agent CLI's login expired, so it waits for a login on its host; then the turn that failed
   * runs again and messages waiting in its inbox are delivered.
   */
  loginRequired: z.boolean().optional(),
  /**
   * Set while the agent waits on the user: the oldest permission request or question still open,
   * what it asks (the question, or the tool call's title), since when, and the request itself, so it
   * can be answered away from the chat.
   */
  waiting: z
    .object({
      kind: z.enum(["permission", "question"]),
      text: z.string(),
      since: z.iso.datetime(),
      request: WaitingRequest,
    })
    .optional(),
});
export type AgentSession = z.infer<typeof AgentSession>;

export const AgentSessionList = z.array(AgentSession);

/** The agent's `model` config option (ACP session config), as a SessionModel; its groups are flattened. */
export const modelOf = (configOptions: acp.SessionConfigOption[] | null | undefined) =>
  selectOf(configOptions, "model");

/** The agent's `effort` config option (its thinking level), the same shape; absent when the model has none. */
export const effortOf = (configOptions: acp.SessionConfigOption[] | null | undefined) =>
  selectOf(configOptions, "effort");

function selectOf(configOptions: acp.SessionConfigOption[] | null | undefined, id: string): SessionModel | undefined {
  const option = configOptions?.find((o) => o.id === id);
  if (option?.type !== "select" || !("currentValue" in option)) return undefined;
  const select = option as acp.SessionConfigSelect;
  const isGroup = (o: object): o is acp.SessionConfigSelectGroup => "groupId" in o;
  const flat = (select.options as (acp.SessionConfigSelectOption | acp.SessionConfigSelectGroup)[]).flatMap((o) =>
    isGroup(o) ? o.options : [o],
  );
  return {
    current: select.currentValue,
    options: flat.map(({ value, name, description }) => ({ value, name, ...(description ? { description } : {}) })),
  };
}

/** The hosts agents can run on: `local` first, then the configured ones. */
export const HostList = z.array(HostId);

/** A command line as its words, e.g. `["ssh", "-T", "box", "claude-agent-acp"]`. */
const CommandWords = z.array(z.string().min(1));

/**
 * A host other than this machine, as Admin › Ephemeral environments edits it: the command that starts its agent
 * (the claude-agent-acp adapter, speaking over the command's stdio), the prefix that runs any other
 * command there, if any (e.g. `ssh -T box`, for the folder browser and agent CLI detection), and the
 * absolute folders agents there may work in.
 */
export const CommandHostSettings = z.object({
  /** Not one with the client, which is another kind (below). */
  client: z.literal(false).optional(),
  command: z
    .tuple([z.string().min(1, "a command is required")], { error: "a command is required" })
    .rest(z.string().min(1)),
  prefix: CommandWords.min(1).optional(),
  roots: z.array(AbsolutePath).min(1, "at least one folder is required"),
});
export type CommandHostSettings = z.infer<typeof CommandHostSettings>;

/**
 * A host that runs the Meatspace client: the prefix that runs a command there (e.g. `ssh box`), which Meatspace starts
 * the way to the client with. What agents may do there is set on that machine.
 */
export const ClientHostSettings = z.object({
  client: z.literal(true),
  prefix: CommandWords.min(1, "a command prefix is required"),
  /** Where the machine's own web server passes on its spaces' Sites. */
  sitesAddress: HttpsOrigin.optional(),
  /** It sleeps while nothing is connected to it, and wakes when something connects: it's let go while idle. */
  maySleep: z.boolean().optional(),
  /** Run on Meatspace's machine before it connects to one it let go, for one that connecting doesn't wake. */
  wakeCommand: CommandWords.min(1).optional(),
  /** Run on Meatspace's machine once it has let one go. */
  sleepCommand: CommandWords.min(1).optional(),
});
export type ClientHostSettings = z.infer<typeof ClientHostSettings>;

/** How another machine is reached. */
export const HostSettings = z.discriminatedUnion("client", [ClientHostSettings, CommandHostSettings]);
export type HostSettings = z.infer<typeof HostSettings>;

/**
 * What agents on another machine may do in Meatspace: send nothing; only answer agents that wrote to them; message any
 * agent; or all that agents on Meatspace's own machine may.
 */
export const MachineLevel = z.enum(["isolated", "replies-only", "chat-only", "full"]);
export type MachineLevel = z.infer<typeof MachineLevel>;

/** A space with a level of its own on the machine it's on, as GET /api/space-levels lists them. */
export const SpaceOwnLevel = z.object({ spaceId: z.string(), name: z.string(), host: z.string(), level: MachineLevel });
export type SpaceOwnLevel = z.infer<typeof SpaceOwnLevel>;

/**
 * A host as Admin shows it: its allowed folders, its settings (other hosts only), whether its agent
 * process is up now (it starts when an agent there is first needed), and why it last failed to
 * start, until it starts.
 */
export const HostInfo = z.object({
  name: HostId,
  roots: z.array(z.string()),
  command: CommandWords.optional(),
  prefix: CommandWords.optional(),
  /** It runs the Meatspace client, so it needs no command, and its folders are set there. */
  client: z.boolean().optional(),
  sitesAddress: z.string().optional(),
  /** What its agents may do (other hosts only). */
  level: MachineLevel.optional(),
  maySleep: z.boolean().optional(),
  wakeCommand: z.array(z.string()).optional(),
  sleepCommand: z.array(z.string()).optional(),
  /** Let go so that it can sleep. */
  asleep: z.boolean().optional(),
  connected: z.boolean(),
  error: z.string().optional(),
});
export type HostInfo = z.infer<typeof HostInfo>;

/** Whether agents on Meatspace's machine may create agents on other machines. */
export const AgentsAcross = z.enum(["off", "from-here"]);
export type AgentsAcross = z.infer<typeof AgentsAcross>;

/** An agent CLI Meatspace can drive, by id. */
export const AGENT_CLIS = { claude: "Claude Code", codex: "Codex" } as const;
export type AgentCliId = keyof typeof AGENT_CLIS;
/** The agent CLI a space runs on unless it says otherwise. */
export const DEFAULT_AGENT_CLI: AgentCliId = "claude";

/** Whether an agent CLI is installed on a host, and logged in there; its version when it's found. */
export const AgentCliStatus = z.object({
  id: z.enum(Object.keys(AGENT_CLIS) as [AgentCliId, ...AgentCliId[]]),
  status: z.enum(["ready", "not-logged-in", "not-found"]),
  version: z.string().optional(),
});
export type AgentCliStatus = z.infer<typeof AgentCliStatus>;

/** Whether this agent CLI is ready to run. */
export const isReady = (cli: AgentCliStatus) => cli.status === "ready";

/** Opens a terminal in the space running an agent CLI's login, on the space's host. */
export const AgentCliLoginRequest = z.object({ spaceId: SpaceId });
export type AgentCliLoginRequest = z.infer<typeof AgentCliLoginRequest>;

/**
 * What a host's Check found: whether its agent process starts (with why not), and, once it does,
 * its agent CLIs, found through its prefix (none without one), or why they couldn't be.
 */
export const HostCheck = z.object({ host: HostInfo, clis: z.array(AgentCliStatus), clisError: z.string().optional() });
export type HostCheck = z.infer<typeof HostCheck>;

/**
 * Starts a session in `cwd`. `mode` is the permission mode to start in (if left out, the role's
 * starting mode, else the server's default, `auto`); `role` starts it from a role, which sets its
 * prompt, model, tools and starting mode.
 */
export const CreateSessionRequest = z.object({
  cwd: z.string().min(1),
  mode: z.string().min(1).optional(),
  role: RoleId.optional(),
  /** The host to run on (this machine by default); `cwd` is a folder there. */
  host: HostId.optional(),
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequest>;

/**
 * A prompt. With `queue`, one the agent can't take now (a turn is running, or its host is offline)
 * waits in its inbox as the user's own message and goes when it can; without, that's refused.
 * `skipBriefing` sends it without the briefing that would go on top, whose bookmark then stays put.
 */
export const PromptRequest = z.object({
  text: z.string().regex(/\S/, "the message is empty"),
  queue: z.boolean().optional(),
  skipBriefing: z.boolean().optional(),
  /** Sends it into the turn that's running now, as steering, instead of queuing it; a normal prompt if the agent is idle. */
  steer: z.boolean().optional(),
  /**
   * For a space's agent: this message's turn runs at low effort, and the session's own effort is put back
   * after it. What's said in conversation mode goes this way when its fast toggle is on. Steering goes
   * at whatever the running turn is on.
   */
  fast: z.boolean().optional(),
  /** Said in conversation mode: the agent is told so with the message (see CONVERSATION_NOTE). */
  conversation: z.boolean().optional(),
});
export type PromptRequest = z.infer<typeof PromptRequest>;

/** Moves a message still waiting one place earlier or later in the queue. */
export const MoveQueuedRequest = z.object({ direction: z.enum(["up", "down"]) });
export type MoveQueuedRequest = z.infer<typeof MoveQueuedRequest>;

/** Switches a session's permission mode to one of the modes it offers. */
export const SetModeRequest = z.object({ modeId: z.string().min(1) });
export type SetModeRequest = z.infer<typeof SetModeRequest>;

/** Switches a session's model to one the agent offers. */
export const SetModelRequest = z.object({ value: z.string().min(1) });
export type SetModelRequest = z.infer<typeof SetModelRequest>;

/** Switches a session's thinking level (effort) to one the model offers. */
export const SetEffortRequest = z.object({ value: z.string().min(1) });
export type SetEffortRequest = z.infer<typeof SetEffortRequest>;

export const PermissionAnswer = z.object({ optionId: z.string() });
export type PermissionAnswer = z.infer<typeof PermissionAnswer>;

/** Runs one of the session's slash commands, as the prompt `/name args`. */
export const RunCommandRequest = z.object({ args: z.string().optional() });
export type RunCommandRequest = z.infer<typeof RunCommandRequest>;

/** One entry in a chat. Streamed chunks are merged on the server, so a message is whole. */
export const ChatItem = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("message"),
    role: z.enum(["user", "agent", "thought"]),
    content: z.array(acpValue<acp.ContentBlock>()),
    /** A user message sent into the turn that was running (steering), not as a prompt of its own. */
    steering: z.boolean().optional(),
    /** The last thing the agent wrote in a turn that's over: what it left the user with, so it never folds away. */
    reply: z.boolean().optional(),
    /** A reply its turn closed with, ending normally and not flagged quiet: it can stand in for earlier ones. */
    whole: z.boolean().optional(),
  }),
  /** A tool call with all its updates applied; `name` is the agent's name for the tool (e.g. `Read`), when it gives one. */
  z.object({ kind: z.literal("tool_call"), toolCall: acpValue<acp.ToolCall>(), name: z.string().optional() }),
  z.object({ kind: z.literal("plan"), plan: acpValue<acp.Plan>() }),
  PermissionItem,
  QuestionItem,
  z.object({ kind: z.literal("notice"), notice: acpValue<acp.Notice>() }),
  z.object({ kind: z.literal("error"), message: z.string() }),
]);
export type ChatItem = z.infer<typeof ChatItem>;

/**
 * The data of one server-sent event on a session's stream. Each event's id is `<epoch>:<seq>`.
 * A stream starts with `reset` whenever the browser's view is from another epoch (another load
 * of the session), and the items follow from scratch. A `session` event with state `dead` ends
 * the epoch: no more events come on that stream. A new one shows the crashed session from its
 * log until it's restarted (woken).
 */
export const SessionEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("reset"), epoch: z.string() }),
  /** Sets the item at `index`, adding it or replacing an earlier version. */
  /** `at` is when the item first appeared, when known (not for a replayed transcript). */
  z.object({
    type: z.literal("item"),
    index: z.number().int().min(0),
    history: z.boolean(),
    item: ChatItem,
    at: z.iso.datetime().optional(),
  }),
  z.object({ type: z.literal("session"), session: AgentSession }),
  /** The session's slash commands, as the agent last reported them. */
  z.object({ type: z.literal("commands"), commands: z.array(acpValue<acp.AvailableCommand>()) }),
  /** On a space's agent's stream: what waits in its inbox, oldest first, sent on connecting and on every change. */
  z.object({ type: z.literal("queue"), entries: z.array(SpaceInboxEntry) }),
  /** On a space's agent's stream: what was delivered from its inbox, oldest first, sent like `queue`. */
  z.object({ type: z.literal("delivered"), entries: z.array(DeliveredEntry) }),
]);
export type SessionEvent = z.infer<typeof SessionEvent>;

/**
 * A folder's subfolders on a host, for the folder browser: GET /api/agents/hosts/:host/folders,
 * with `?path=` for a folder; without it, the host's roots (the folders agents may work in).
 */
export const FolderListing = z.object({
  /** The folder listed, as its real path; absent for the roots. */
  path: z.string().optional(),
  /** The root it is in, as its real path; absent for the roots. */
  root: z.string().optional(),
  /** Its subfolders' full paths, by name; hidden folders and symlinks are left out. */
  folders: z.array(z.string()),
});
export type FolderListing = z.infer<typeof FolderListing>;

/** `chosen`, unless it isn't among the `ready` CLIs and another is; `chosen` while none is known to be. */
export const readyOr = (chosen: string, ready: string[]): string =>
  ready.length === 0 || ready.includes(chosen) ? chosen : (ready[0] as string);
