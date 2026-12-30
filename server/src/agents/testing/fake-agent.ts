/**
 * A scripted ACP agent for tests, run as a child process like the real adapter. It keeps each
 * session's updates in `<dir>/<sessionId>.json` (the dir is its first argument), so a new
 * process can replay them on session/load. What it does depends on the prompt:
 *
 * - `tool`: a tool call that asks for permission, then reports what was chosen.
 * - `think and plan`: thinks, then writes a to-do list and works through it, sending the whole list after
 *   each step, like the Claude adapter's TodoWrite plans.
 * - `next step`: completes the second step and starts the third.
 * - `allow <tool> <json>`: calls Meatspace's tool with that input, asking permission first.
 * - `edit <path>`: an Edit call with its diff that asks Allow, Always allow or Deny, like Claude in its
 *   default mode; once always allowed, later edits in the session don't ask. In plan mode it only
 *   says what it would edit.
 * - `wait`: streams nothing until cancelled, or until a `_session/steering` request steers it: the turn then
 *   says `steered: <text>` and ends. Steering a session with no running turn answers `promptRequired`, like the adapter.
 * - `slowly`: says `0 ` to `19 `, one every 50 ms.
 * - `ask`: asks a form question (only if the client advertised form elicitations), then reports
 *   the answer as JSON.
 * - `ask user <json>`: asks AskUserQuestion's questions (the tool's input, `{ questions }`) as the
 *   Claude adapter does, with its own code, then reports the tool's answers as JSON.
 * - `more commands`: adds a `/extra` slash command.
 * - `use sonnet`: switches the session's model to `sonnet` itself, like a `/model` inside Claude.
 * - `usage`: reports its context window as 31000 tokens used of 200000, as the Claude adapter does after a turn.
 * - `leave plan`: switches the session's mode to `default` itself, like Claude leaving plan mode.
 * - `role`: reports, as JSON, the `_meta` its session was last created or loaded with, the
 *   model set through `session/set_config_option` and the mode set through `session/set_mode`.
 * - `compacts`: reports a finished compaction.
 * - `crash`: exits at once.
 * - `killed`: is killed, as by the kernel when memory runs out.
 * - `cli killed`: only this session's own process is, during the turn (as the Claude adapter reports it), or with
 *   `cli killed after` once it's over.
 * - `turn <json>`: a turn of replies (strings), tool calls (0), calls sending words to another agent
 *   (`{ send: <tool>, input }`) and a wait (null).
 * - `quiet`: replies with a message flagged `<nothing-new/>`.
 * - `read image <path>`: a completed Read call on the path, as the Claude adapter reports an image it read: with the
 *   picture, if the path is absolute and the file is there.
 * - `cat <path>`: replies with the file's text, as an agent reading an attachment would.
 * - `wake me in <seconds>`: has itself woken then, as Claude's ScheduleWakeup tool does (it only says so here).
 * - `open`: reports, as JSON, the ids of the sessions open in this process.
 * - `mcp <tool> <json args>`: calls the tool on the session's `acp` MCP server (MCP-over-ACP),
 *   and reports the outcome as JSON. `mcp-on <serverId> <tool> <json args>` calls it on any
 *   server id instead.
 * - `servers`: reports, as JSON, the MCP servers the session was last created or loaded with.
 * - `listens`: reports how many `subscriptions/listen` requests are open in this process.
 *
 * Like Claude, session/new and session/load list the tools of the session's `acp` MCP server
 * before they return, and fail if that fails.
 * - `effort`: says the thinking level the turn runs at (see `<dir>/effort` below).
 * - anything else: echoes the prompt back in two chunks.
 *
 * Only the prompt's last line, context blocks apart, is matched against these, so a command can follow a header (as in
 * an inbox delivery); the echo has the whole prompt.
 *
 * While the file `next-id` is in its dir, session/new answers with its text as the session id.
 *
 * While the file `logged-out` is in its dir, session/new, session/load and every prompt fail with
 * ACP's auth_required, like the Claude adapter once its CLI's login has expired.
 * The `model` config option offers `default`, `opus`, `sonnet`, `haiku` and any in `<dir>/models.json`; other values fail.
 * `session/close` closes a session; prompting a closed one fails until it's loaded again.
 * Every session reports its slash commands (`/review` and `/plan`) after it's created or loaded.
 * Sessions start in mode `acceptEdits`, both new and loaded (like Claude with a permissive
 * `defaultMode` in its settings), so the client has to set the mode it wants. Mode `broken` is
 * offered but refused.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
// Unstable: the stable schema refuses `acp` MCP servers (MCP-over-ACP).
import * as acp from "@agentclientprotocol/sdk/unstable";
// The Claude adapter's own AskUserQuestion bridge, by path: its package doesn't export it.
import { answerAskUserQuestion } from "../../../../node_modules/@agentclientprotocol/claude-agent-acp/dist/elicitation.js";
import { CONTEXT_MARK } from "../cli/cli";

/** The to-do list `think and plan` writes; the last one is long, to show truncation. */
const STEPS = [
  "Read the notes",
  "Write the summary",
  "Check every link in the summary against the docs folder and fix the ones that point at pages that moved",
];

const dir = process.argv[2];
if (!dir) throw new Error("usage: fake-agent <dir>");
const transcript = (id: string) => join(dir, `${id}.json`);
const refuseIfLoggedOut = () => {
  if (existsSync(join(dir as string, "logged-out"))) throw acp.RequestError.authRequired();
};
const load = (id: string): acp.SessionUpdate[] => JSON.parse(readFileSync(transcript(id), "utf8"));
/** Whole or not at all: some tests kill this process while it works. */
const save = (id: string, log: acp.SessionUpdate[]) => {
  writeFileSync(`${transcript(id)}.new`, JSON.stringify(log));
  renameSync(`${transcript(id)}.new`, transcript(id));
};
const modes: acp.SessionModeState = {
  currentModeId: "acceptEdits",
  availableModes: ["default", "acceptEdits", "plan", "auto", "broken"].map((id) => ({ id, name: id })),
};

/** Sessions with a turn running, and how to end it as cancelled. */
const cancels = new Map<string, () => void>();
/** A running `wait` turn's way to be steered, by session. */
const steers = new Map<string, (text: string) => void>();
let canAsk = false;
/** What each session was set up with in this process. */
const setups = new Map<string, { meta: unknown; model: string; mode?: string }>();
/** Each session's MCP servers, from its last session/new or session/load. */
const servers = new Map<string, unknown[]>();
const mcp = new acp.McpOverAcpCaller({ clientInfo: { name: "fake-agent", version: "0" } });
const acpServer = (sessionId: string) =>
  (servers.get(sessionId) ?? []).find((s) => (s as { type?: string }).type === "acp") as
    | { serverId: string }
    | undefined;
/** Open `subscriptions/listen` requests. */
let listens = 0;
/**
 * Lists the session's tools, as Claude does while it starts the session. Like Claude, it also
 * opens a `subscriptions/listen` request that stays open, and doesn't cancel it when the session
 * closes.
 */
const listTools = async (client: acp.AgentContext, sessionId: string) => {
  const server = acpServer(sessionId);
  if (!server) return;
  listens++;
  void mcp
    .request(client, server.serverId, "subscriptions/listen", { notifications: { toolsListChanged: true } })
    .catch(() => undefined)
    .finally(() => listens--);
  const outcome = await mcp.request(client, server.serverId, "tools/list", {});
  if ("error" in outcome) throw new Error(`tools/list failed: ${outcome.error.message}`);
};
/** A `turn` step calling Meatspace's sending tool `send` with `input`. */
type Send = { send: string; input: Record<string, unknown> };
/** Reports the call as the Claude adapter does: its input, empty at first, comes once it has streamed in. */
async function sends(
  send: (u: acp.SessionUpdate) => Promise<unknown>,
  toolCallId: string,
  { send: tool, input }: Send,
) {
  const name = `mcp__meatspace__${tool}`;
  const _meta = { claudeCode: { toolName: name } };
  await send({ sessionUpdate: "tool_call", toolCallId, title: name, status: "pending", rawInput: {}, _meta });
  await send({ sessionUpdate: "tool_call_update", toolCallId, rawInput: input, _meta });
  await send({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", _meta });
}
const models = ["default", "opus", "sonnet", "haiku"];
/** `models`, plus those in `<dir>/models.json`, as if an upgrade of the agent had added them. */
const offeredModels = (): string[] => {
  const file = join(dir, "models.json");
  return existsSync(file) ? [...models, ...JSON.parse(readFileSync(file, "utf8"))] : models;
};
/** Offered once `<dir>/effort` exists; each session's level, which starts at `high`. */
const efforts = new Map<string, string>();
const effortOption = (sessionId: string): acp.SessionConfigOption[] =>
  existsSync(join(dir, "effort"))
    ? [
        {
          id: "effort",
          name: "Effort",
          type: "select",
          currentValue: efforts.get(sessionId) ?? "high",
          options: ["low", "medium", "high"].map((value) => ({ value, name: value })),
        },
      ]
    : [];
const modelOption = (model: string): acp.SessionConfigOption[] => [
  {
    id: "model",
    name: "Model",
    type: "select",
    currentValue: model,
    options: offeredModels().map((value) => ({ value, name: value })),
  },
];

const commands: acp.AvailableCommand[] = [
  { name: "review", description: "Review the code", input: { hint: "what to review" } },
  { name: "plan", description: "Make a plan" },
];
/** Like the Claude adapter: commands come in an update just after session/new or session/load returns. */
const sendCommands = (client: acp.AgentContext, sessionId: string, availableCommands = commands) =>
  setTimeout(() =>
    client.notify(acp.methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: "available_commands_update", availableCommands },
    }),
  );

/**
 * A call of Meatspace's tool `tool` that asks first, as Claude does in its default mode. The request names only the
 * call, so the card has to find the rest in the chat, as with Codex.
 */
async function asksFirst(
  client: acp.AgentContext,
  sessionId: string,
  tool: string,
  rawInput: Record<string, unknown>,
  send: (update: acp.SessionUpdate) => Promise<void>,
): Promise<string> {
  const toolCallId = randomUUID();
  const _meta = { claudeCode: { toolName: `mcp__meatspace__${tool}` } };
  const title = `meatspace: ${tool}`;
  await send({ sessionUpdate: "tool_call", toolCallId, title, status: "pending", rawInput, _meta });
  const answer: acp.RequestPermissionResponse = await client.request(acp.methods.client.session.requestPermission, {
    sessionId,
    toolCall: { toolCallId },
    options: [
      { optionId: "allow-once", name: "Yes", kind: "allow_once" },
      { optionId: "allow-always", name: "Yes, and don't ask again", kind: "allow_always" },
      { optionId: "reject", name: "No", kind: "reject_once" },
    ],
  });
  const chosen = answer.outcome.outcome === "selected" ? answer.outcome.optionId : "cancelled";
  await send({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", _meta });
  return `answered ${chosen}`;
}

/** Sessions whose edits were allowed for good ("Always allow"), so later ones don't ask. */
const editsAllowed = new Set<string>();
/**
 * Like Claude editing a file in its default mode: an Edit call with its diff, asking permission with
 * Allow, Always allow and Deny unless edits were allowed for good. Returns what happened.
 */
async function editFile(
  client: acp.AgentContext,
  sessionId: string,
  path: string,
  send: (update: acp.SessionUpdate) => Promise<void>,
): Promise<string> {
  const toolCallId = randomUUID();
  const _meta = { claudeCode: { toolName: "Edit" } };
  const content: acp.ToolCallContent[] = [{ type: "diff", path, oldText: "hello", newText: "hello, world" }];
  const call = { toolCallId, title: `Edit ${path}`, kind: "edit" as const, content, _meta };
  await send({ sessionUpdate: "tool_call", ...call, status: "pending" });
  let chosen = "always";
  if (!editsAllowed.has(sessionId)) {
    const answer: acp.RequestPermissionResponse = await client.request(acp.methods.client.session.requestPermission, {
      sessionId,
      toolCall: call,
      options: [
        { optionId: "allow-once", name: "Yes", kind: "allow_once" },
        { optionId: "allow-always", name: "Yes, allow all edits during this session", kind: "allow_always" },
        { optionId: "reject", name: "No", kind: "reject_once" },
      ],
    });
    chosen = answer.outcome.outcome === "selected" ? answer.outcome.optionId : "cancelled";
    if (chosen === "allow-always") editsAllowed.add(sessionId);
  }
  const ran = chosen !== "reject" && chosen !== "cancelled";
  await send({ sessionUpdate: "tool_call_update", toolCallId, status: ran ? "completed" : "failed" });
  return ran ? `edited ${path}` : `didn't edit ${path}`;
}

acp
  .agent({ name: "fake-agent" })
  .onRequest(acp.methods.agent.initialize, ({ params }) => {
    canAsk = !!params.clientCapabilities?.elicitation?.form;
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true },
    };
  })
  .onRequest(acp.methods.agent.session.new, async ({ params, client }) => {
    refuseIfLoggedOut();
    // `<dir>/next-id` names the id it answers with, as a hostile peer could choose one.
    const chosen = join(dir, "next-id");
    const sessionId = existsSync(chosen) ? readFileSync(chosen, "utf8") : randomUUID();
    save(sessionId, []);
    setups.set(sessionId, { meta: params._meta ?? null, model: "default" });
    servers.set(sessionId, params.mcpServers);
    await listTools(client, sessionId);
    sendCommands(client, sessionId);
    return { sessionId, modes, configOptions: [...modelOption("default"), ...effortOption(sessionId)] };
  })
  .onRequest(acp.methods.agent.session.setConfigOption, ({ params }) => {
    const setup = setups.get(params.sessionId);
    if (!setup) throw acp.RequestError.resourceNotFound(params.sessionId);
    if (params.configId === "effort") {
      efforts.set(params.sessionId, String(params.value));
      return { configOptions: [...modelOption(setup.model), ...effortOption(params.sessionId)] };
    }
    if (params.configId !== "model" || typeof params.value !== "string" || !offeredModels().includes(params.value))
      throw acp.RequestError.invalidParams(undefined, `no ${params.configId} option ${String(params.value)}`);
    setup.model = params.value;
    return { configOptions: [...modelOption(setup.model), ...effortOption(params.sessionId)] };
  })
  .onRequest(acp.methods.agent.session.load, async ({ params, client }) => {
    refuseIfLoggedOut();
    if (!existsSync(transcript(params.sessionId))) throw acp.RequestError.resourceNotFound(params.sessionId);
    setups.set(params.sessionId, { meta: params._meta ?? null, model: "default" });
    servers.set(params.sessionId, params.mcpServers);
    await listTools(client, params.sessionId);
    for (const update of load(params.sessionId))
      await client.notify(acp.methods.client.session.update, { sessionId: params.sessionId, update });
    sendCommands(client, params.sessionId);
    return { modes, configOptions: [...modelOption("default"), ...effortOption(params.sessionId)] };
  })
  .onRequest(acp.methods.agent.session.setMode, ({ params }) => {
    if (params.modeId === "broken") throw acp.RequestError.internalError(undefined, "broken mode");
    if (!modes.availableModes.some((m) => m.id === params.modeId))
      throw acp.RequestError.invalidParams(undefined, `no mode ${params.modeId}`);
    const setup = setups.get(params.sessionId);
    if (setup) setup.mode = params.modeId;
    return {};
  })
  .onRequest(acp.methods.agent.session.close, ({ params }) => {
    setups.delete(params.sessionId);
    return {};
  })
  .onRequest(
    "_session/steering",
    { parse: (params: unknown) => params as { sessionId: string; prompt: acp.ContentBlock[] } },
    ({ params }) => {
      const steer = steers.get(params.sessionId);
      if (!steer) return { outcome: "promptRequired", reason: "noRunningTurn" };
      steer(params.prompt.map((b) => (b.type === "text" ? b.text : "")).join(""));
      return { outcome: "injected" };
    },
  )
  .onNotification(acp.methods.agent.session.cancel, ({ params }) => cancels.get(params.sessionId)?.())
  .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => {
    const { sessionId } = params;
    if (!setups.has(sessionId)) throw acp.RequestError.resourceNotFound(sessionId);
    refuseIfLoggedOut();
    const prompt = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("");
    const own = params.prompt.map((b) => (b.type === "text" && !b.text.startsWith(CONTEXT_MARK) ? b.text : ""));
    const text = own.join("").split("\n").at(-1) ?? "";
    const log = load(sessionId);
    const record = (update: acp.SessionUpdate) => {
      log.push(update);
      save(sessionId, log);
    };
    const send = async (update: acp.SessionUpdate) => {
      record(update);
      await client.notify(acp.methods.client.session.update, { sessionId, update });
    };
    // Like the Claude adapter, every chunk carries the id of its message.
    const replyId = randomUUID();
    const say = (t: string) =>
      send({ sessionUpdate: "agent_message_chunk", messageId: replyId, content: { type: "text", text: t } });
    // Like the Claude adapter: the prompt comes back only in a replay, not live.
    record({ sessionUpdate: "user_message_chunk", messageId: randomUUID(), content: { type: "text", text: prompt } });

    if (text === "crash") process.exit(1);
    if (text === "killed") process.kill(process.pid, "SIGKILL");
    if (text.startsWith("cli killed")) {
      setups.delete(sessionId);
      if (text.endsWith("after")) return { stopReason: "end_turn" };
      throw acp.RequestError.internalError(
        undefined,
        "The Claude Agent process exited unexpectedly. Please start a new session.",
      );
    }
    // The level this turn runs at.
    if (text === "effort") {
      await say(`effort ${efforts.get(sessionId) ?? "high"}`);
      return { stopReason: "end_turn" };
    }
    // A reply flagged as not worth showing, its token split across chunks.
    if (text === "quiet") {
      await say("<nothing");
      await say("-new/> Same report.");
      return { stopReason: "end_turn" };
    }
    // "limit [<reset time>]": the turn dies on the usage limit, as the adapter reports it.
    if (text.startsWith("limit")) {
      const message = "You've hit your 5-hour limit · resets 6pm (America/Los_Angeles)";
      const resetsAt = text.split(" ")[1];
      throw new acp.RequestError(-32003, message, { errorKind: "rate_limit", ...(resetsAt && { resetsAt }) });
    }
    // Like the adapter: a Monitor is an async task that runs on after the turn, then ends.
    // (Not part of the SDK's schema, so it's sent as the adapter does, unchecked.)
    if (text === "monitor" || text === "monitor ends") {
      const update =
        text === "monitor"
          ? {
              sessionUpdate: "async_task_spawned",
              asyncTaskId: "mon1",
              taskType: "monitor",
              description: "wait for a file",
            }
          : { sessionUpdate: "async_task_state_update", asyncTaskId: "mon1", state: "completed" };
      await client.notify(acp.methods.client.session.update, { sessionId, update } as never);
      await say(text);
      return { stopReason: "end_turn" };
    }
    // Like the adapter, which names a call's tool only once: not in the later updates, with its input and its end.
    const report = async (toolName: string, title: string, end: object) => {
      const toolCallId = `${toolName}-${Date.now()}`;
      const _meta = { claudeCode: { toolName } };
      const start = { sessionUpdate: "tool_call" as const, toolCallId, title, status: "pending" as const, _meta };
      await client.notify(acp.methods.client.session.update, { sessionId, update: start });
      const update = { sessionUpdate: "tool_call_update" as const, toolCallId, status: "completed" as const, ...end };
      await client.notify(acp.methods.client.session.update, { sessionId, update });
    };
    if (text.startsWith("wake me in ")) {
      await report("ScheduleWakeup", "ScheduleWakeup", { rawInput: { delaySeconds: Number(text.split(" ").at(-1)) } });
      await say(text);
      return { stopReason: "end_turn" };
    }
    // Claude Code runs an Agent call in the background by itself, which only the call's result says.
    if (text === "subagent unasked") {
      await report("Agent", "Review it", { rawOutput: "Async agent launched successfully.\nagentId: a1" });
      await say(text);
      return { stopReason: "end_turn" };
    }
    // Like the adapter with no subagent sessions: the Agent call completes at its launch; the subagent's end is
    // known only from the turn that takes its report, which starts with no prompt open.
    // "subagent ends unnamed": the turn that takes the report doesn't name it (the notice came earlier, attached to a turn).
    if (text === "subagent" || text === "subagent ends" || text === "subagent ends unnamed") {
      const update =
        text === "subagent"
          ? {
              sessionUpdate: "tool_call" as const,
              toolCallId: "agent1",
              title: "Agent",
              status: "completed" as const,
              rawInput: { description: "Review it", prompt: "review", run_in_background: true },
              _meta: { claudeCode: { toolName: "Agent" } },
            }
          : {
              sessionUpdate: "async_task_spawned",
              asyncTaskId: "turn1",
              taskType: "turn",
              description:
                text === "subagent ends"
                  ? 'Agent "Review it" finished'
                  : "Claude Code started a turn without a prompt.",
            };
      await client.notify(acp.methods.client.session.update, { sessionId, update } as never);
      await say(text);
      return { stopReason: "end_turn" };
    }
    // A turn Claude Code starts by itself right after, which never reports an end.
    // "stuck turn noisy" also sends the housekeeping a load produces (usage, commands, the notice's text), no work.
    if (text === "stuck turn" || text === "stuck turn noisy") {
      await say(text);
      setTimeout(async () => {
        const send = (update: object) =>
          client.notify(acp.methods.client.session.update, { sessionId, update } as never);
        void send({ sessionUpdate: "async_task_spawned", asyncTaskId: "turn9", taskType: "turn" });
        if (text === "stuck turn noisy") {
          await send({ sessionUpdate: "usage_update", used: 10, size: 1000 });
          await send({ sessionUpdate: "available_commands_update", availableCommands: [] });
          await send({
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: "<task-notification>stopped" },
          });
        }
      }, 50);
      return { stopReason: "end_turn" };
    }
    // A turn started by itself (a wakeup, a Monitor event) that only its hook tells of, at work until cancelled.
    if (text === "woke") {
      await say(text);
      setTimeout(async () => {
        const server = acpServer(sessionId);
        // With no tools, the test runs the hook itself.
        if (server)
          await mcp.request(client, server.serverId, "tools/call", {
            name: "pending_briefing",
            arguments: { prompt: text },
          });
        const writing = setInterval(() => void say(" still working"), 200);
        cancels.set(sessionId, () => {
          clearInterval(writing);
          cancels.delete(sessionId);
          void say(" cancelled");
        });
      }, 100);
      return { stopReason: "end_turn" };
    }
    // Work of a turn no update tells the start of, once the file `work` is in its dir.
    if (text === "works later") {
      const look = setInterval(() => {
        if (!existsSync(join(dir as string, "work"))) return;
        clearInterval(look);
        void say("still working");
      }, 20);
      return { stopReason: "end_turn" };
    }
    // Like codex-acp: a turn Codex starts by itself right after, seen only from its thread's status.
    if (text === "own turn") {
      await say(text);
      const status = (type: string) =>
        client.notify(acp.methods.client.session.update, {
          sessionId,
          update: { sessionUpdate: "session_info_update", _meta: { codex: { threadStatus: { type } } } },
        });
      setTimeout(() => void status("active"), 50);
      setTimeout(() => void status("idle"), 400);
      return { stopReason: "end_turn" };
    }
    // Like codex-acp after `/compact` (not part of the SDK's schema, so it's sent unchecked).
    if (text === "compacts") {
      const update = { sessionUpdate: "compaction_update", compactionId: "c1", status: "completed" };
      await client.notify(acp.methods.client.session.update, { sessionId, update } as never);
      await say("compacted");
      return { stopReason: "end_turn" };
    }
    if (text === "slowly") {
      for (let i = 0; i < 20; i++) {
        await say(`${i} `);
        await new Promise((r) => setTimeout(r, 50));
      }
      return { stopReason: "end_turn" };
    }
    if (text === "wait") {
      const steered = await new Promise<string | undefined>((resolve) => {
        cancels.set(sessionId, () => resolve(undefined));
        steers.set(sessionId, resolve);
      });
      cancels.delete(sessionId);
      steers.delete(sessionId);
      if (steered === undefined) return { stopReason: "cancelled" };
      await say(`steered: ${steered}`);
      return { stopReason: "end_turn" };
    }
    if (text === "ask" && canAsk) {
      const answer = await client.request(acp.methods.client.elicitation.create, {
        mode: "form",
        sessionId,
        message: "Which database?",
        requestedSchema: {
          type: "object",
          required: ["db"],
          properties: {
            db: {
              type: "string",
              title: "Database",
              oneOf: [
                { const: "pg", title: "Postgres" },
                { const: "sqlite", title: "SQLite" },
              ],
            },
            extras: { type: "array", title: "Extras", items: { anyOf: [{ const: "redis", title: "Redis" }] } },
            note: { type: "string", title: "Note", maxLength: 20 },
          },
        },
      });
      await say(`answer: ${JSON.stringify(answer)}`);
      return { stopReason: answer.action === "cancel" ? "cancelled" : "end_turn" };
    }
    // A remark, a tool call, then a flagged reply: each text a message of its own.
    if (text === "aside") {
      const reply = (t: string) =>
        send({ sessionUpdate: "agent_message_chunk", messageId: randomUUID(), content: { type: "text", text: t } });
      await reply("Only my own two builders are working, so I'll ask those.");
      const toolCallId = randomUUID();
      await send({ sessionUpdate: "tool_call", toolCallId, title: "git status", kind: "execute", status: "completed" });
      await reply("<nothing-new/> Same report.");
      return { stopReason: "end_turn" };
    }
    const said = /^reply with (.*)$/s.exec(text);
    if (said) {
      await say(said[1] ?? "");
      return { stopReason: "end_turn" };
    }
    // A turn as told, in JSON: each text a message of its own, 0 a tool call, null a wait until cancelled.
    const turn = /^turn (.*)$/s.exec(text);
    if (turn) {
      for (const step of JSON.parse(turn[1] ?? "[]") as (string | 0 | null | Send)[]) {
        if (step === null) {
          await new Promise<void>((resolve) => cancels.set(sessionId, resolve));
          cancels.delete(sessionId);
          return { stopReason: "cancelled" };
        }
        const toolCallId = randomUUID();
        if (typeof step === "object") {
          await sends(send, toolCallId, step);
          continue;
        }
        await send(
          step === 0
            ? { sessionUpdate: "tool_call", toolCallId, title: "git status", kind: "execute", status: "completed" }
            : { sessionUpdate: "agent_message_chunk", messageId: toolCallId, content: { type: "text", text: step } },
        );
      }
      return { stopReason: "end_turn" };
    }
    const asked = /^ask user (.*)$/s.exec(text);
    if (asked && canAsk) {
      const input = JSON.parse(asked[1] ?? "{}");
      // Like the adapter, a cancelled question aborts the tool use. stdout is the ACP stream, so it logs to stderr.
      // Like Claude, the question comes from a tool call of its own.
      const toolUseID = randomUUID();
      await send({ sessionUpdate: "tool_call", toolCallId: toolUseID, title: "AskUserQuestion", status: "pending" });
      try {
        const answer = await answerAskUserQuestion(input, {
          sessionId,
          toolUseID,
          reportUnanswered: () => false,
          elicit: async (request: acp.CreateElicitationRequest) => ({
            response: await client.request(acp.methods.client.elicitation.create, request),
          }),
          logger: { error: console.error },
        });
        await say(`answers: ${JSON.stringify(answer.behavior === "allow" ? answer.updatedInput?.answers : answer)}`);
        return { stopReason: "end_turn" };
      } catch {
        return { stopReason: "cancelled" };
      }
    }
    if (text === "role") {
      await say(JSON.stringify(setups.get(sessionId)));
      return { stopReason: "end_turn" };
    }
    if (text === "open") {
      await say(JSON.stringify([...setups.keys()]));
      return { stopReason: "end_turn" };
    }
    if (text === "listens") {
      await say(String(listens));
      return { stopReason: "end_turn" };
    }
    if (text === "servers") {
      await say(JSON.stringify(servers.get(sessionId)));
      return { stopReason: "end_turn" };
    }
    const call = /^mcp(?:-on (\S+))? (\S+)(?: (.*))?$/s.exec(text);
    if (call) {
      const [, on, name, args] = call;
      const serverId = on ?? acpServer(sessionId)?.serverId ?? "none";
      try {
        const outcome = await mcp.request(client, serverId, "tools/call", {
          name: name ?? "",
          arguments: args ? JSON.parse(args) : {},
        });
        await say(JSON.stringify(outcome));
      } catch (e) {
        await say(JSON.stringify({ failed: (e as Error).message }));
      }
      return { stopReason: "end_turn" };
    }
    if (text === "more commands") {
      sendCommands(client, sessionId, [...commands, { name: "extra", description: "Added later" }]);
      await say("ok");
      return { stopReason: "end_turn" };
    }
    if (text === "usage") {
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: { sessionUpdate: "usage_update", used: 31000, size: 200000 },
      });
      await say("ok");
      return { stopReason: "end_turn" };
    }
    if (text === "use sonnet") {
      const setup = setups.get(sessionId);
      if (setup) setup.model = "sonnet";
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: { sessionUpdate: "config_option_update", configOptions: modelOption("sonnet") },
      });
      await say("ok");
      return { stopReason: "end_turn" };
    }
    if (text === "leave plan") {
      await client.notify(acp.methods.client.session.update, {
        sessionId,
        update: { sessionUpdate: "current_mode_update", currentModeId: "default" },
      });
      await say("ok");
      return { stopReason: "end_turn" };
    }
    if (text === "read and run") {
      // A Read, a Bash and a failed Grep call the way the Claude adapter reports them: its tool name in `_meta`,
      // the title, then the output as fenced Markdown once each completes.
      const calls = [
        { name: "Read", title: "Read docs/notes.md", kind: "read" as const, output: "1\t# Notes\n2\tHello" },
        {
          name: "Bash",
          title: "git log --oneline --max-count=20 -- server/src/agents web/src/chat shared/src",
          kind: "execute" as const,
          output: "ae8c766 first\nc36b16a second",
        },
        // A failed call with no output.
        { name: "Grep", title: "TODO", kind: "search" as const, output: "" },
      ];
      for (const { name, title, kind, output } of calls) {
        const toolCallId = randomUUID();
        const _meta = { claudeCode: { toolName: name } };
        await send({ sessionUpdate: "tool_call", toolCallId, title, kind, status: "pending", _meta });
        await send({
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: output ? "completed" : "failed",
          content: output ? [{ type: "content", content: { type: "text", text: `\`\`\`\n${output}\n\`\`\`` } }] : [],
          _meta,
        });
      }
      await say("done");
      return { stopReason: "end_turn" };
    }
    const image = /^read image (.+)$/.exec(text);
    if (image) {
      const toolCallId = randomUUID();
      const _meta = { claudeCode: { toolName: "Read" } };
      await send({
        sessionUpdate: "tool_call",
        toolCallId,
        title: `Read ${image[1]}`,
        kind: "read",
        status: "pending",
        _meta,
      });
      const file = image[1] ?? "";
      const picture: acp.ToolCallContent[] = existsSync(file)
        ? [
            {
              type: "content",
              content: { type: "image", mimeType: "image/png", data: readFileSync(file).toString("base64") },
            },
          ]
        : [];
      await send({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", content: picture, _meta });
      await say("done");
      return { stopReason: "end_turn" };
    }
    if (text === "think and plan" || text === "next step") {
      const thought = randomUUID();
      const think = (t: string) =>
        send({ sessionUpdate: "agent_thought_chunk", messageId: thought, content: { type: "text", text: t } });
      const plan = (done: number, doing: number) =>
        send({
          sessionUpdate: "plan",
          entries: STEPS.map((content, i) => ({
            content,
            priority: "medium" as const,
            status:
              i < done ? ("completed" as const) : i < done + doing ? ("in_progress" as const) : ("pending" as const),
          })),
        });
      if (text === "next step") {
        await plan(1, 1);
        await plan(2, 1);
        await say("next done");
        return { stopReason: "end_turn" };
      }
      await think("The user wants a plan.\n\n");
      await think("I'll list the steps, then start on the first one.");
      await plan(0, 0);
      await plan(0, 1);
      await plan(1, 0);
      await say("planned");
      return { stopReason: "end_turn" };
    }
    if (text === "tool") {
      const toolCallId = randomUUID();
      await send({ sessionUpdate: "tool_call", toolCallId, title: "Run ls", kind: "execute", status: "pending" });
      const answer: acp.RequestPermissionResponse = await client.request(acp.methods.client.session.requestPermission, {
        sessionId,
        toolCall: {
          toolCallId,
          title: "Run ls",
          rawInput: { command: "ls", description: "List the files in the folder" },
        },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      const chosen = answer.outcome.outcome === "selected" ? answer.outcome.optionId : "cancelled";
      await send({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: chosen === "allow" ? "completed" : "failed",
      });
      await say(`permission: ${chosen}`);
      return { stopReason: chosen === "cancelled" ? "cancelled" : "end_turn" };
    }
    const cat = /^cat (.+)$/.exec(text);
    if (cat) {
      await say(readFileSync(cat[1] ?? "", "utf8"));
      return { stopReason: "end_turn" };
    }
    const allow = /^allow (\w+) (\{.*\})$/s.exec(text);
    if (allow) {
      await say(await asksFirst(client, sessionId, allow[1] ?? "", JSON.parse(allow[2] ?? "{}"), send));
      return { stopReason: "end_turn" };
    }
    const edit = /^edit (\S+)$/.exec(text);
    if (edit && setups.get(sessionId)?.mode === "plan") {
      await say(`Plan: edit ${edit[1]}`);
      return { stopReason: "end_turn" };
    }
    if (edit) {
      await say(await editFile(client, sessionId, edit[1] ?? "", send));
      return { stopReason: "end_turn" };
    }
    await say("echo: ");
    await say(prompt);
    return { stopReason: "end_turn" };
  })
  .connect(acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
