import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ActivityPage,
  type HearAboutSubspaces,
  HOME_SPACE_ID,
  InboxEntryList,
  type LinkHappened,
  type PromptRequest,
  type PushAlert,
  Space,
} from "@meatspace/shared";
import { generateSignedCookie } from "hono/cookie";
import { expect } from "vitest";
import { ActivityLog } from "../../activity/log";
import { AgentTokens } from "../../agent-api/tokens";
import type { HolderInterface } from "../../agents/holder/protocol";
import { HostAdmin } from "../../agents/host-admin";
import type { AgentManager } from "../../agents/manager";
import { Registry } from "../../agents/registry";
import { fakeAgentCommand } from "../../agents/testing/fake";
import { createApp } from "../../app";
import { SESSION_COOKIE } from "../../auth/session";
import { makeTestAuth } from "../../auth/testing";
import { BackgroundWork } from "../../background/machine";
import { DayEndSetting } from "../../daily/day-end";
import { runnableWorkflow } from "../../flows/run";
import { spaceReader } from "../../flows/session";
import { FlowStore } from "../../flows/store";
import type { Linking } from "../../linked/linking";
import { levelsIn, MachineLevels } from "../../machines/levels";
import { spaceLevelsOf } from "../../machines/space-levels";
import { notificationsFor } from "../../notify";
import { sendAlerts } from "../../notify/alerts";
import { PushoverError } from "../../notify/pushover";
import { importOldTracker } from "../../requests/import";
import type { TrackerOptions } from "../../requests/tracker";
import { RoleStore } from "../../roles/store";
import { type Clock, Scheduler } from "../../schedule/scheduler";
import { AgentsAcrossSetting } from "../../spaces/across-machines";
import { newSpaceSettings, SpaceDefaultsSetting } from "../../spaces/defaults";
import { SpaceFolders } from "../../spaces/folders";
import { PinsSetting } from "../../spaces/pins";
import { SpaceStore } from "../../spaces/store";
import { Tasks, type TasksOptions } from "../../tasks/tasks";
import { FakeTerminalBackend } from "../../terminals/testing/fake";
import { agentsWithChain } from "..";
import { InboxStore } from "../inbox";
import { ReportingPrompts } from "../prompts";
import { SummaryRewrite } from "../rewrite";
import { type Summarizer, SummarizerSetting } from "../summarizer";

// A server with the chain of command for end-to-end tests: the HTTP API, and the meatspace tools
// called by the fake ACP agent over MCP-over-ACP (`mcp <tool> <json>` prompts).

const auth = await makeTestAuth();
const cookie = await generateSignedCookie(SESSION_COOKIE, String(Date.now() + 600_000), auth.secret);

const running: { agents: AgentManager; stop: () => void }[] = [];
/** Stops every server started since the last call; for afterEach. */
export async function stopServers() {
  for (const { agents, stop } of running.splice(0)) {
    stop();
    await agents.close();
  }
}

export const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "meatspace-chain-")));

/** Waits for `check` to return something truthy. */
export async function until<T>(check: () => T | Promise<T>, what = "condition"): Promise<NonNullable<T>> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** What the fake summarizer was asked, by every server here; it answers with the prompt's last line. */
export const summarized: string[] = [];
const fakeSummarize: Summarizer = async (prompt) => {
  summarized.push(prompt);
  if (prompt.includes("FAIL_SUMMARY")) throw new Error("the summarizer failed");
  return `summary of ${prompt.split("\n").at(-1)}`;
};

/**
 * The scheduler's clock in tests: a minute takes 100ms. One clock for every server here, so a
 * restarted one carries on from the last runs the one before kept.
 */
const t0 = Date.now();
export const fastClock: Clock = {
  now: () => t0 + (Date.now() - t0) * 600,
  after: (ms, fn) => setTimeout(fn, ms / 600),
};

/** A server; pass the dirs of an earlier one to simulate a restart. */
export function makeServer(
  dirs = { config: tmp(), transcripts: tmp(), projects: tmp() },
  now?: () => number,
  summarize: Summarizer = fakeSummarize,
  inputChars = 200_000,
  /** Off for tests of the summaries themselves, which the descriptions' background runs would interleave with. */
  {
    describeIdle = true,
    judge,
    summaryWaitMs,
    holder,
    onHold = false,
    heldSince,
    linking,
    linkRefuses,
    happened,
  }: {
    /** What main.ts passes on to links. */
    happened?: (space: string, ...events: (keyof LinkHappened)[]) => void;
    linkRefuses?: TrackerOptions["linkRefuses"] & TasksOptions["linkRefuses"];
    describeIdle?: boolean;
    judge?: Summarizer;
    summaryWaitMs?: number;
    /** Its agents run there, and go on without it: call `begin` once it's made, as main.ts does at its start. */
    holder?: HolderInterface;
    /** Started on hold, or the start after that: what main.ts then leaves out of its start is left out here too. */
    onHold?: boolean;
    heldSince?: string;
    linking?: () => Linking | undefined;
  } = {},
) {
  const roles = new RoleStore(join(dirs.config, "claude", "agents"), dirs.config);
  const flows = new FlowStore(dirs.config);
  const activity = new ActivityLog(dirs.config);
  const scheduler = new Scheduler(join(dirs.config, "schedule.json"), fastClock);
  const spaceDefaults = new SpaceDefaultsSetting(dirs.config);
  const spaces = new SpaceStore(dirs.config, () => newSpaceSettings(spaceDefaults, roles));
  importOldTracker(dirs.config, spaces);
  const inbox = new InboxStore(dirs.config);
  // Spaces' made folders go in the projects folder, where agents may work.
  const folders = new SpaceFolders(spaces, {
    attachments: "/tmp/meatspace-test-attachments",
    root: () => join(dirs.projects, "spaces"),
    resolveFolder: (path, host) => agents.resolveFolder(path, host),
    checkHost: (host) => agents.checkHost(host),
    remote: (host) => agents.remoteFolders(host),
  });
  const prompts = new ReportingPrompts(dirs.config);
  const summarizer = new SummarizerSetting(dirs.config);
  const agentsAcross = new AgentsAcrossSetting(dirs.config);
  const levels = new MachineLevels(() => levelsIn(dirs.config), spaceLevelsOf(dirs.config, spaces));
  // No other machine to write on.
  const background = new BackgroundWork({
    chosen: () => summarizer.all().host,
    machines: {
      list: () => [],
      writes: () => false,
      whenConnected: async () => undefined,
      ask: async () => {
        throw new Error("there's no machine");
      },
    },
    levels,
    detectHere: async () => [],
  });
  const agentTokens = new AgentTokens((id) => agents.get(id) !== undefined);
  const registry = new Registry(dirs.config);
  const pins = new PinsSetting(dirs.config);
  const {
    agents,
    chain,
    briefings,
    summaries,
    subscriptions,
    spaceAgents,
    spaceSummaries,
    descriptions,
    updates,
    needsYou,
    tracker,
    daily,
    workers,
    across,
  } = agentsWithChain({
    ...(linking && { linking }),
    linkRefuses,
    agentsAcross: () => agentsAcross.get(),
    levels,
    dayEnd: new DayEndSetting(dirs.config),
    holding: { claudeDir: join(dirs.config, "claude"), codexHome: join(dirs.config, "codex-home") },
    registry,
    roles,
    flows,
    inbox,
    roots: [dirs.projects],
    command: fakeAgentCommand(dirs.transcripts),
    ...(holder && { holder }),
    activity,
    summarize,
    judge,
    summaryWaitMs,
    briefAhead: false,
    prompts,
    inputChars,
    scheduler,
    dataDir: dirs.config,
    onHold,
    ...(heldSince && { heldSince }),
    now,
    spaces: { store: spaces, folders },
    api: { fetch: (req) => app.fetch(req), tokenOf: (id) => agentTokens.of(id) },
  });
  const tasks = new Tasks({
    agents,
    chain,
    inbox,
    spaces,
    folders,
    spaceAgents,
    scheduler,
    activity,
    dataDir: dirs.config,
    onHold,
    linkRefuses,
    workflow: runnableWorkflow(flows, roles, (id) => spaceReader(levels, spaces, agents, id)),
    usedWorkflow: (space, flow) => flows.uses.add(space, flow),
  });
  const stops: (() => void)[] = [];
  const start = (goingOn?: ReadonlySet<string>) => {
    stops.push(chain.start(goingOn), ...(onHold ? [] : [subscriptions.start()]));
    tasks.start();
    if (heldSince) tasks.skipMissed();
    if (goingOn) spaceAgents.goOn(goingOn);
    const taken = agents.goOn();
    if (!onHold) stops.push(scheduler.start(), ...(describeIdle ? [descriptions.start()] : []));
    return taken;
  };
  if (!holder) void start();
  const server = {
    agents,
    stop: () => {
      for (const s of stops) s();
    },
  };
  running.push(server);
  /** Takes over the agents the server before it left running; returns their ids. */
  const begin = async () => {
    const left = new Set(agents.left());
    await start(left);
    return left;
  };
  /** Stops it as a deploy does: the agents in `holder` go on. */
  const leave = async () => {
    running.splice(running.indexOf(server), 1);
    server.stop();
    chain.hold();
    agents.takeNoMore();
    await agents.answersTaken(5000);
    await agents.close();
    activity.flushAll((id) => agents.goesOn(id));
  };
  // Alerts are kept here instead of going out: through which notifier, to whom, and what.
  const alerts: { via: "push" | "pushover"; to: string; alert: PushAlert }[] = [];
  const notifications = notificationsFor(dirs.config, {
    push: async (device, payload) => {
      if (device.endpoint.endsWith("/gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
      if (device.endpoint.endsWith("/refused")) throw Object.assign(new Error("bad VAPID key"), { statusCode: 403 });
      alerts.push({ via: "push", to: device.endpoint, alert: JSON.parse(payload) });
    },
    pushover: async (keys, alert) => {
      if (keys.appToken === "bad") throw new PushoverError("application token is invalid");
      alerts.push({ via: "pushover", to: keys.userKey, alert });
    },
  });
  sendAlerts({ agents, spaces, updates, ...notifications, ...(happened && { happened }) });
  const app = createApp({
    auth,
    agentTokens,
    agents,
    inbox,
    chain,
    roles,
    flows,
    spaces: { store: spaces, folders },
    spaceAgents,
    hosts: new HostAdmin(dirs.config, agents, levels, (host) => spaces.hosts().has(host)),
    activity,
    pins,
    agentsAcross,
    across,
    levels,
    subscriptions,
    spaceSummaries,
    descriptions,
    tracker,
    daily,
    reporting: { summarizer, prompts, rewrite: new SummaryRewrite(summaries, summarizer), background },
    tasks,
    notifications,
    terminals: new FakeTerminalBackend(),
    usage: async () => ({}) as never,
  });
  const call = (path: string, init: Omit<RequestInit, "body"> & { body?: unknown } = {}) =>
    app.request(`/api${path}`, {
      ...init,
      headers: { cookie, "content-type": "application/json", ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const prompt = (id: string, text: string, extra: Omit<PromptRequest, "text"> = {}) =>
    call(`/agents/sessions/${id}/prompt`, { method: "POST", body: { text, ...extra } });
  const state = (id: string) => agents.get(id)?.state;
  /** Waits until `id` is between turns (asleep counts: a prompt wakes it). */
  const idle = (id: string) => until(() => state(id) !== "running", `${id} between turns`);
  /**
   * Prompts and waits for that turn to end; returns the agent's reply, taken as the turn ends
   * (before an inbox delivery can start the next one). Retries while a delivery holds the session.
   * A delivery can also start and end between `idle` and the prompt, so turns are paired: the
   * accepted prompt's turn is the last one started, and its reply is that turn's end.
   */
  const ask = async (id: string, text: string, extra: Omit<PromptRequest, "text"> = {}) => {
    for (;;) {
      await idle(id);
      // As on a real server, the briefing was written ahead, so the message carries it.
      await agents.refreshBriefing(id, { force: true });
      let starts = 0;
      const ends: string[] = [];
      let wake = () => {};
      const off = agents.on((e) => {
        if (e.type === "host_up" || e.id !== id) return;
        if (e.type === "turn_start") starts++;
        // An end without a start seen here is a turn that began before listening.
        else if ((e.type === "turn_end" || e.type === "crashed") && ends.length < starts) {
          ends.push(agents.lastMessage(id) ?? "");
          wake();
        }
      });
      const res = await prompt(id, text, extra);
      if (res.status === 202) {
        const mine = starts;
        while (ends.length < mine) await new Promise<void>((resolve) => (wake = resolve));
        off();
        return ends[mine - 1] as string;
      }
      off();
      expect(res.status).toBe(409);
    }
  };
  /** Calls a tool as session `id`; returns the MCP outcome. */
  const tool = async (id: string, name: string, args: unknown = {}) =>
    JSON.parse(await ask(id, `mcp ${name} ${JSON.stringify(args)}`));
  /** A tool's JSON result (its text content). */
  const result = async (id: string, name: string, args: unknown = {}) => {
    const outcome = await tool(id, name, args);
    expect(outcome.result?.isError, JSON.stringify(outcome)).toBeFalsy();
    return JSON.parse(outcome.result.content[0].text);
  };
  const inboxOf = async (id: string) => InboxEntryList.parse(await (await call(`/agents/sessions/${id}/inbox`)).json());
  const activityOf = async (id: string) =>
    ((await (await call(`/activity/sessions/${id}`)).json()) as ActivityPage).events;
  const createSpace = async (name: string, parentId = HOME_SPACE_ID, hearAboutSubspaces?: HearAboutSubspaces) => {
    const res = await call("/spaces", { method: "POST", body: { name, parentId, settings: { hearAboutSubspaces } } });
    expect(res.status, await res.clone().text()).toBe(201);
    return Space.parse(await res.json());
  };
  /** Starts the space's agent with a first prompt and waits for that turn; returns the agent's id. */
  const startSpace = async (space: Space) => {
    expect((await call(`/spaces/${space.id}/agent/prompt`, { method: "POST", body: { text: "hi" } })).status).toBe(202);
    const id = (await until(() => spaceAgents.of(space.id), "the space's agent")).id;
    await until(() => agents.get(id)?.state === "idle", `${space.name}'s first turn`);
    // Its bookmark starts with the first briefing, which a real server writes as the turn ends.
    await agents.refreshBriefing(id, { force: true });
    return id;
  };
  /** Spaces Team and its subspace Task, each with an agent; Team's first turn, after Task's, starts its bookmark. */
  const spaceTeam = async (hearAboutSubspaces?: HearAboutSubspaces) => {
    const top = await createSpace("Team", HOME_SPACE_ID, hearAboutSubspaces);
    const task = await createSpace("Task", top.id);
    const worker = await startSpace(task);
    const lead = await startSpace(top);
    return { top, task, lead, worker };
  };
  return {
    flows,
    app,
    begin,
    descriptions,
    spaceSummaries,
    leave,
    agentTokens,
    dirs,
    notifications,
    spaces,
    levels,
    agentsAcross,
    activity,
    folders,
    spaceAgents,
    workers,
    agents,
    chain,
    briefings,
    registry,
    updates,
    needsYou,
    pins,
    tracker,
    daily,
    roles,
    summaries,
    subscriptions,
    scheduler,
    tasks,
    inbox,
    call,
    prompt,
    state,
    idle,
    ask,
    tool,
    result,
    inboxOf,
    activityOf,
    createSpace,
    startSpace,
    spaceTeam,
    alerts,
  };
}
