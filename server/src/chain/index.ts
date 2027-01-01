import { join } from "node:path";
import { type AgentsAcross, plainReply, sentByUser } from "@meatspace/shared";
import type { ActivityLog } from "../activity/log";
import type { AppApi } from "../agent-api/call";
import { HeldTurns } from "../agents/held";
import { AgentManager, type AgentManagerOptions } from "../agents/manager";
import { readFinishedAgents, readSessionWork } from "../agents/workflows";
import { DailyGoals, type DailyGoalsOptions } from "../daily/daily";
import type { FlowStore } from "../flows/store";
import { JobFile } from "../job-file";
import type { Linking } from "../linked/linking";
import { chatOnly, type MachineLevels } from "../machines/levels";
import type { RepliesSetting } from "../replies";
import { Tracker, type TrackerOptions } from "../requests/tracker";
import type { Scheduler } from "../schedule/scheduler";
import { AcrossMachines } from "../spaces/across-machines";
import { FirstMessage, RestartAsked, SpaceAgents } from "../spaces/agent";
import { attachmentsRoot, type SpaceFolders } from "../spaces/folders";
import { NeedsYou } from "../spaces/needs-you";
import type { SpaceStore } from "../spaces/store";
import { SpaceUpdates } from "../spaces/updates";
import { SpaceWorkers, WorkerJob } from "../spaces/workers";
import { Briefings } from "./briefings";
import { Chain } from "./chain";
import { sessionContext } from "./context";
import type { InboxStore } from "./inbox";
import type { PromptSource } from "./prompts";
import { dropRefused } from "./refused";
import { SpaceDescriptions } from "./space-descriptions";
import { SpaceSummaries } from "./space-summaries";
import { Subscriptions } from "./subscriptions";
import { BranchSummaries } from "./summaries";
import type { Summarizer } from "./summarizer";
import { ToolCalls } from "./tool-calls";
import { makeTools } from "./tools";

/**
 * The agent manager with the chain of command on top: every session gets the meatspace tools,
 * prompts get the briefings of the subscriptions delivered on them, `chain` delivers inboxes once
 * started (`chain.start()`), and `subscriptions` deliver the rest once started (and `scheduler`
 * is). `summaries` are the spaces' branch summaries, `spaceSummaries` their Summary tabs, `descriptions` what each is for (refreshed as spaces go idle once started), and `spaceAgents` the spaces' agents, `updates` which spaces have new updates, `tracker` the user's requests, `daily` their todos and past days, `calls` the tool calls that mustn't run twice, `workers` those agents start, `across` what agents may do across machines; agents start workers as child spaces through the tools.
 */
export function agentsWithChain(
  opts: Omit<AgentManagerOptions, "tools" | "brief" | "record" | "history" | "context" | "holderAttached"> & {
    inbox: InboxStore;
    activity: ActivityLog;
    summarize: Summarizer;
    /** Judges whether a reply needs the user (see NeedsYou); left out by tests that don't use it. */
    judge?: Summarizer;
    /** The reporting prompts. */
    prompts: PromptSource;
    /** The most the summarizer takes in one prompt, in characters. */
    inputChars: number;
    scheduler: Scheduler;
    dataDir: string;
    /** The hour the user's day ends at. */
    dayEnd: DailyGoalsOptions["dayEnd"];
    /** The user's workflows, for the get_workflow tool; left out by tests that don't use it. */
    flows?: FlowStore;
    spaces: { store: SpaceStore; folders: SpaceFolders };
    /** The app's own API, for the app_api tool; left out by tests that don't use it. */
    api?: AppApi;
    /** The server started on hold (see startHold), or this is the start after that, and when it began. */
    onHold?: boolean;
    heldSince?: string;
    /** The space whose agent handles problems with the agent tools (see settings.supportSpaceId). */
    supportSpaceId?: string;
    /** Which agents may make agents on other machines (see AgentsAcrossSetting); left out by tests that don't use it: none. */
    agentsAcross?: () => AgentsAcross;
    /** What each other machine's agents may do; left out by tests that don't use it: chat only. */
    levels?: MachineLevels;
    /** The user's chat reply settings and themes; left out by tests: today's. */
    replies?: RepliesSetting;
    /** The links to other Meatspaces, made once the machines there are; left out by tests that don't use them. */
    linking?: () => Linking | undefined;
    /**
     * Claude Code's folder and Meatspace's Codex one, for holding a session to only asking (see agents/held.ts);
     * left out by tests that don't use it, whose sessions can't be held.
     */
    holding?: { claudeDir: string; codexHome: string };
    /** See `TrackerOptions`. */
    linkRefuses?: TrackerOptions["linkRefuses"];
  },
): {
  agents: AgentManager;
  chain: Chain;
  summaries: BranchSummaries;
  subscriptions: Subscriptions;
  spaceAgents: SpaceAgents;
  spaceSummaries: SpaceSummaries;
  descriptions: SpaceDescriptions;
  updates: SpaceUpdates;
  briefings: Briefings;
  tracker: Tracker;
  daily: DailyGoals;
  needsYou: NeedsYou;
  calls: ToolCalls;
  workers: SpaceWorkers;
  across: AcrossMachines;
  levels: MachineLevels;
} {
  const {
    inbox,
    activity,
    summarize,
    judge,
    prompts,
    inputChars,
    scheduler,
    dataDir,
    dayEnd,
    spaces,
    flows,
    api,
    supportSpaceId,
    agentsAcross = () => "off",
    levels = chatOnly(),
    onHold,
    heldSince,
    replies,
    linking,
    linkRefuses,
    holding,
    ...rest
  } = opts;
  const record = activity.record;
  const calls = new ToolCalls(dataDir);
  const agents: AgentManager = new AgentManager({
    ...rest,
    ...(holding && { held: new HeldTurns({ ...holding, dataDir, registry: rest.registry }) }),
    ...(replies && { replySettings: () => replies.settings() }),
    onHold,
    heldSince,
    nameOf: (session, address) => linking?.()?.nameOf(session, address),
    // On hold, briefings are the plain facts: a summary would call a model.
    ...(onHold && { briefAhead: false }),
    workflowNames: () => flows?.list().map((f) => f.name) ?? [],
    readableDirs: [attachmentsRoot(dataDir)],
    spaceFolder: (id) => spaces.folders.folder(id),
    record,
    handling: activity.handling,
    messageOpen: activity.messageOpen,
    history: (id) => activity.events(id),
    tools: (id, host, spaceId) =>
      makeTools(
        {
          chain,
          agents,
          roles: opts.roles,
          flows,
          inbox,
          summaries,
          spaces: spaces.store,
          folders: spaces.folders,
          spaceAgents,
          workers,
          across,
          levels,
          prompts,
          descriptions,
          tracker,
          daily,
          calls,
          api,
          supportSpaceId,
          ...(replies && { replies }),
          linking: linking?.(),
        },
        id,
        host,
        spaceId,
      ),
    holderAttached: (host, openCalls) => calls.attached(host, openCalls),
    brief: (id, o) => subscriptions.prepare(id, onHold ? { plain: true } : o),
    context: {
      prompt: (id, text) => context.prompt(id, text),
      compacted: (id) => context.compacted(id),
    },
  });
  const across = new AcrossMachines({ spaces: spaces.store, agents, setting: agentsAcross, levels });
  const chain = new Chain({
    spaces: spaces.store,
    agents,
    inbox,
    record,
    levels,
    requestOf: (id) => tracker.requestOf(id),
    linked: () => linking?.(),
    history: (id) => activity.events(id),
    onHold,
    heldSince,
  });
  // Before anything reads them.
  const upFrom = (start: string | null | undefined) => {
    const up: string[] = [];
    for (let id = start; id && spaces.store.has(id); id = spaces.store.get(id).parentId) up.push(id);
    return up;
  };
  dropRefused(
    dataDir,
    (sessionId) => upFrom(agents.get(sessionId)?.spaceId),
    (spaceId) => upFrom(spaceId).slice(1),
  );
  const summaries = new BranchSummaries({
    spaces: spaces.store,
    agents,
    activity,
    summarize,
    prompts,
    inputChars,
    levels,
    dataDir,
  });
  const descriptions = new SpaceDescriptions({
    spaces: spaces.store,
    agents,
    inbox,
    summaries,
    summarize,
    prompts,
    levels,
    dataDir,
  });
  const briefings = new Briefings({
    spaces: spaces.store,
    agents,
    activity,
    inbox,
    summarize,
    prompts,
    inputChars,
    record,
    levels,
    dataDir,
    dailyReadTo: () => daily.readTo(),
  });
  const daily = new DailyGoals({ activity, briefings, scheduler, summarize, inputChars, levels, dataDir, dayEnd });
  const spaceSummaries = new SpaceSummaries({ spaces: spaces.store, activity, briefings, descriptions, dataDir });
  const subscriptions = new Subscriptions({
    spaces: spaces.store,
    agents,
    briefings,
    chain,
    scheduler,
    record,
    levels,
    dataDir,
  });
  const updates = new SpaceUpdates(dataDir, spaces.store, agents);
  const lastReply = (spaceId: string) => {
    const id = agents.ofSpace(spaceId)?.id;
    const said = id && activity.events(id).findLast((e) => e.type === "message" && e.role === "agent");
    return said && said.type === "message" ? plainReply(said.text) : undefined;
  };
  const needsYou = new NeedsYou(
    dataDir,
    spaces.store,
    agents,
    judge,
    lastReply,
    (id) => tracker.requestOf(id),
    onHold,
    {
      blockedIn: (id) => tracker.blockedIn(id),
      turnBegan: (id) => tracker.turnBegan(id),
      unblock: (id) => tracker.unblock(id),
    },
    (sessionId) => inbox.waiting(sessionId).some(sentByUser),
  );
  const tracker = new Tracker({
    dataDir,
    spaces: spaces.store,
    agents,
    inbox,
    needsYou,
    levels,
    linkRefuses,
  });
  const context = sessionContext({
    agents,
    roles: opts.roles,
    flows,
    tracker,
    levels,
    replySettings: replies && (() => replies.settings()),
  });
  const spaceAgents = new SpaceAgents({
    spaces: spaces.store,
    agents,
    chain,
    updates,
    firstMessages: new JobFile(join(dataDir, "first-messages.json"), FirstMessage),
    restarts: new JobFile(join(dataDir, "restarts-asked.json"), RestartAsked),
    summary: (id) => summaries.lastWritten(id),
    folderOf: (id) => spaces.folders.agentFolder(id),
    attachmentsDir: (id) => spaces.folders.attachmentsDir(id),
    sessionWork: opts.projectsDir ? (id) => readSessionWork(opts.projectsDir as string, id) : undefined,
    finishedAgents: opts.projectsDir ? (id, run) => readFinishedAgents(opts.projectsDir as string, id, run) : undefined,
    pendingBriefing: (id) => {
      const pending = subscriptions.pendingBriefing(id);
      // The chip promises one: have it written, so the next message carries it (nothing is written ahead after a restart).
      if (pending && !onHold) void agents.prepareBriefing(id);
      return pending;
    },
  });
  const workers = new SpaceWorkers({
    spaces: spaces.store,
    folders: spaces.folders,
    spaceAgents,
    agents,
    chain,
    roles: opts.roles,
    tracker,
    jobs: new JobFile(join(dataDir, "worker-jobs.json"), WorkerJob),
    working: (run) => calls.working(run),
    across,
  });
  // An ended agent leaves nothing behind: its follows and its followers (the chain withdraws its
  // inbox and tells its manager). One replaced by a new conversation hands them over.
  agents.on((e) => {
    if (e.type !== "ended") return;
    if (e.replacedBy) subscriptions.handOver(e.id, e.replacedBy);
    else subscriptions.forget(e.session);
  });
  return {
    agents,
    chain,
    summaries,
    subscriptions,
    spaceAgents,
    spaceSummaries,
    briefings,
    descriptions,
    updates,
    tracker,
    daily,
    needsYou,
    calls,
    workers,
    across,
    levels,
  };
}
