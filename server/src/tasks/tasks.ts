import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ActivityEvent,
  type ActivityPayload,
  CreateTaskRequest,
  Task,
  type TaskView,
  taskLog,
} from "@meatspace/shared";
import { z } from "zod";
import type { ActivityLog } from "../activity/log";
import { summarize } from "../activity/log";
import type { AgentManager } from "../agents/manager";
import { hostOf, isRemote } from "../agents/off-machine";
import type { Chain } from "../chain/chain";
import type { InboxStore } from "../chain/inbox";
import type { RunnableWorkflow } from "../flows/run";
import { writeJsonFile } from "../json-file";
import { cronEvery } from "../schedule/cron";
import type { Scheduler } from "../schedule/scheduler";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceFolders } from "../spaces/folders";
import type { SpaceStore } from "../spaces/store";

/** A task that can't be made or run as asked; the message says why. */
export class TaskError extends Error {}
export class TaskNotFoundError extends Error {}
/** Run now while a run is going, or on a disabled task. */
export class TaskConflictError extends Error {}

export type TasksOptions = {
  agents: AgentManager;
  chain: Chain;
  inbox: InboxStore;
  spaces: SpaceStore;
  folders: SpaceFolders;
  spaceAgents: SpaceAgents;
  scheduler: Scheduler;
  activity: ActivityLog;
  dataDir: string;
  workflow: RunnableWorkflow;
  /** Told of each workflow a schedule runs in its space. */
  usedWorkflow: (spaceId: string, flowId: string) => void;
  /** The server started on hold (see startHold): only the user runs a task. */
  onHold?: boolean;
};

const jobId = (id: string) => `task:${id}`;

/** The most of a process's output kept for its run: the end of it, so a chatty one can't fill memory. */
const MAX_OUTPUT = 64 * 1024;

type Outcome = {
  outcome: "ok" | "failed";
  /** The session a prompt went to. */
  prompted?: string;
  output?: string;
  exitCode?: number | null;
  error?: string;
};
/** A run that the server's end cut off. */
const CUT_OFF: Outcome = { outcome: "failed", error: "Meatspace restarted during the run" };

function turnOutcome(prompted: string, stopReason: string, output?: string): Outcome {
  const ok = stopReason === "end_turn";
  return {
    outcome: ok ? "ok" : "failed",
    prompted,
    ...(output ? { output } : {}),
    ...(ok ? {} : { error: `the turn stopped: ${stopReason}` }),
  };
}

/** How the turn that delivered the inbox entry ended, if the session's log has its end. */
function endInLog(log: readonly ActivityEvent[], session: string, entry: string): Outcome | undefined {
  const from = log.findIndex((e) => e.type === "prompt" && e.entry === entry);
  if (from < 0) return undefined;
  const turn = log.slice(from);
  const i = turn.findIndex((e) => e.type === "turn_telling");
  const end = turn[i];
  if (end?.type !== "turn_telling") return undefined;
  const said = turn.slice(0, i).findLast((e) => e.type === "message" && e.role === "agent");
  return turnOutcome(session, end.stopReason, said?.type === "message" ? said.text : undefined);
}

/** A run going: its process, or how to end a prompt run's wait. */
type Running = { child?: ChildProcess; cancel?: (why: string) => void };

/**
 * Scheduled tasks: each belongs to a space and has a cron schedule and an action (a prompt or a
 * workflow for the space's agent, or a shell command), and may post each run's result to a space's queue. All of them are kept in
 * `<config>/tasks.json`; they run on the shared Scheduler, so a restart keeps their clocks, and a
 * run missed while the server was down runs once at startup. A task due while its run is still
 * going skips that run. Each run is recorded in the task's activity log, `task-<id>`.
 */
export class Tasks {
  private readonly file: string;
  private tasks: Task[];
  private readonly running = new Map<string, Running>();
  /** When each task's last run started (ms), from its log. */
  private readonly lastRuns = new Map<string, number>();
  /** How each task's last run that wasn't skipped ended, from its log. */
  private readonly lastOutcomes = new Map<string, "ok" | "failed">();
  /** The runs that were going when the server before this one ended, whose agent may still be at it. */
  private readonly unfinished: { task: Task; entry: string }[] = [];

  constructor(private readonly opts: TasksOptions) {
    this.file = join(opts.dataDir, "tasks.json");
    this.tasks = existsSync(this.file) ? z.array(Task).parse(JSON.parse(readFileSync(this.file, "utf8"))) : [];
    for (const t of this.tasks) {
      const events = opts.activity.events(taskLog(t.id));
      const started = events.findLast((e) => e.type === "task_run_started");
      if (started) this.lastRuns.set(t.id, Date.parse(started.ts));
      const ended = events.findLast((e) => e.type === "task_run_ended" && e.outcome !== "skipped");
      if (ended?.type === "task_run_ended" && ended.outcome !== "skipped") this.lastOutcomes.set(t.id, ended.outcome);
      const last = events.at(-1);
      if (last?.type !== "task_run_started") continue;
      if (last.entry) this.unfinished.push({ task: t, entry: last.entry });
      else this.ended(t.id, CUT_OFF);
    }
  }

  /**
   * Puts the enabled tasks on the scheduler (which runs them once it's started), and goes on with the runs of the
   * server before this one: before the agents it left running go on, so their turns' ends are heard.
   */
  start() {
    for (const { task, entry } of this.unfinished.splice(0)) void this.goOn(task, entry);
    for (const t of this.tasks) this.schedule(t);
  }

  /** Runs that came due while the server was down, or on hold, aren't made up for. Before the scheduler starts. */
  skipMissed() {
    for (const t of this.tasks) this.opts.scheduler.skipMissed(jobId(t.id));
  }

  private async goOn(task: Task, entry: string) {
    const { inbox, agents, activity } = this.opts;
    const sent = inbox.get(entry);
    const session = sent && agents.get(sent.to);
    if (!session) return this.ended(task.id, CUT_OFF);
    let result = sent.deliveredAt ? endInLog(activity.events(sent.to), sent.to, entry) : undefined;
    if (!result && sent.deliveredAt && session.state !== "running") result = CUT_OFF;
    if (!result) {
      const running: Running = {};
      this.running.set(task.id, running);
      result = await this.waitFor(sent.to, running, () => entry).finally(() => this.running.delete(task.id));
    }
    await this.conclude(task, result);
  }

  list(): TaskView[] {
    return this.tasks.map((t) => this.view(t));
  }

  get(id: string): TaskView {
    return this.view(this.find(id));
  }

  create(req: CreateTaskRequest, request?: string): TaskView {
    const task = {
      ...this.checked(CreateTaskRequest.parse(req)),
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      ...(request && { request }),
    };
    this.tasks = [...this.tasks, task];
    this.save();
    this.schedule(task);
    return this.view(task);
  }

  /**
   * Replaces the task's fields; a run going carries on. Only what changed is checked, so an
   * orphaned task can still be disabled or edited.
   */
  replace(id: string, req: CreateTaskRequest): TaskView {
    const old = this.find(id);
    const { createdAt, request } = old;
    const task = { ...this.checked(CreateTaskRequest.parse(req), old), id, createdAt, ...(request && { request }) };
    this.tasks = this.tasks.map((t) => (t.id === id ? task : t));
    this.save();
    this.schedule(task);
    return this.view(task);
  }

  /**
   * Removes the task and ends a run it has going: its process is stopped, and a prompt not yet
   * delivered is taken back out of the inbox. Its log stays.
   */
  remove(id: string) {
    this.find(id);
    this.tasks = this.tasks.filter((t) => t.id !== id);
    this.save();
    this.opts.scheduler.remove(jobId(id));
    this.opts.inbox.withdraw((e) => e.kind === "task" && e.task === id);
    const running = this.running.get(id);
    running?.cancel?.("the task was removed");
    stopProcess(running);
  }

  /** Stops every task process running, e.g. as the server exits: they run in their own groups, so nothing else would. */
  stopAll() {
    for (const running of this.running.values()) stopProcess(running);
  }

  /** The spaces of the shell commands running now, which end with this server. */
  commandsRunning(): string[] {
    return this.tasks.filter((t) => this.running.get(t.id)?.child).map((t) => t.spaceId);
  }

  /** Runs the task now, in the background. */
  runNow(id: string, { byUser = false } = {}) {
    const task = this.find(id);
    if (!task.enabled) throw new TaskConflictError("the task is disabled");
    if (this.opts.onHold && !byUser) throw new TaskConflictError("Meatspace is on hold: only the user can run a task");
    if (this.running.has(id)) throw new TaskConflictError("the task is already running");
    void this.run(task, "now", byUser);
  }

  /** Where a process task in space `spaceId` runs: `cwd`, checked, else the space's folder. */
  folderOf(spaceId: string, cwd?: string): string {
    try {
      return cwd ? this.opts.agents.resolveFolder(cwd) : this.opts.folders.ensure(spaceId);
    } catch (e) {
      throw new TaskError((e as Error).message);
    }
  }

  private find(id: string): Task {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) throw new TaskNotFoundError(`no task ${id}`);
    return task;
  }

  /**
   * The fields, if they can be a task: the things they name exist. Against
   * the task's `old` fields, only an action or output that changed is checked.
   */
  private checked(fields: Omit<Task, "id" | "createdAt" | "request">, old?: Task) {
    const same = (a: unknown, b: unknown) => old !== undefined && JSON.stringify(a) === JSON.stringify(b);
    const { spaceId, action, output } = fields;
    if (!same(spaceId, old?.spaceId) && !this.opts.spaces.has(spaceId)) throw new TaskError(`no space ${spaceId}`);
    // An unchanged folder is already a real one under the roots, checked again at each run.
    if (action.kind === "process" && action.cwd && !same(action, old?.action)) {
      try {
        action.cwd = this.opts.agents.resolveFolder(action.cwd);
      } catch (e) {
        throw new TaskError((e as Error).message);
      }
    }
    if (action.kind === "workflow" && !same(action, old?.action)) {
      try {
        this.opts.workflow(action.workflow, spaceId);
      } catch (e) {
        throw new TaskError((e as Error).message);
      }
    }
    if (output && !same(output, old?.output) && !this.opts.spaces.has(output.spaceId))
      throw new TaskError(`no space ${output.spaceId}`);
    return fields;
  }

  private view(task: Task): TaskView {
    const { scheduler } = this.opts;
    const last = this.lastRuns.get(task.id);
    const outcome = this.lastOutcomes.get(task.id);
    const next = task.enabled ? scheduler.due(jobId(task.id)) : undefined;
    const { spaces } = this.opts;
    const orphaned = !spaces.has(task.spaceId) || (task.output !== undefined && !spaces.has(task.output.spaceId));
    return {
      ...task,
      ...(last === undefined ? {} : { lastRun: new Date(last).toISOString() }),
      ...(outcome ? { lastOutcome: outcome } : {}),
      ...(next === undefined ? {} : { nextRun: new Date(next).toISOString() }),
      running: this.running.has(task.id),
      orphaned,
    };
  }

  private schedule(task: Task) {
    const { scheduler } = this.opts;
    if (!task.enabled) return scheduler.remove(jobId(task.id));
    scheduler.set(jobId(task.id), cronEvery(task.schedule), () => {
      const current = this.tasks.find((t) => t.id === task.id);
      if (current) void this.run(current, "schedule");
    });
  }

  /** One run: skipped if one is going; recorded in the task's log, and its result sent on. */
  private async run(task: Task, trigger: "schedule" | "now", byUser = false) {
    if (this.running.has(task.id)) {
      this.record(task.id, { type: "task_run_ended", outcome: "skipped" });
      return;
    }
    const running: Running = {};
    this.running.set(task.id, running);
    this.lastRuns.set(task.id, Date.now());
    const entry = randomUUID();
    this.record(task.id, { type: "task_run_started", trigger, ...(task.action.kind !== "process" && { entry }) });
    let result: Outcome;
    try {
      if (!this.opts.spaces.has(task.spaceId)) throw new TaskError(`its space ${task.spaceId} is gone`);
      const { action } = task;
      if (action.kind === "process") result = await this.runProcess(task, action, running);
      else {
        // A workflow is read at each run, so later edits count.
        const text = action.kind === "prompt" ? action.text : this.opts.workflow(action.workflow, task.spaceId).prompt;
        if (action.kind === "workflow") this.opts.usedWorkflow(task.spaceId, action.workflow);
        // Run now on a workflow is the user starting it, so its reply shows like one to their prompt.
        result = await this.runPrompt(task, text, running, { entry, byUser: byUser && action.kind === "workflow" });
      }
    } catch (e) {
      result = { outcome: "failed", error: (e as Error).message };
    } finally {
      this.running.delete(task.id);
    }
    await this.conclude(task, result);
  }

  private ended(id: string, { output, ...rest }: Outcome) {
    this.lastOutcomes.set(id, rest.outcome);
    this.record(id, { type: "task_run_ended", ...rest, ...(output ? { output: summarize(output) } : {}) });
  }

  private async conclude(task: Task, result: Outcome) {
    this.ended(task.id, result);
    if (this.tasks.some((t) => t.id === task.id)) await this.sendOutput(task, result);
  }

  private runProcess(
    task: Task,
    action: Extract<Task["action"], { kind: "process" }>,
    running: Running,
  ): Promise<Outcome> {
    // Checked again: the folder may have changed (say, into a symlink out of the roots) since.
    const cwd = this.folderOf(task.spaceId, action.cwd);
    return new Promise((resolve) => {
      const child = spawn("sh", ["-c", action.command], {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        // Its own process group, which removing the task stops.
        detached: true,
      });
      running.child = child;
      let output = "";
      const take = (chunk: string) => {
        output = (output + chunk).slice(-MAX_OUTPUT);
      };
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", take);
      child.on("error", (e) => resolve({ outcome: "failed", output, error: e.message }));
      child.on("close", (code, signal) =>
        resolve({
          outcome: code === 0 ? "ok" : "failed",
          output,
          exitCode: code,
          ...(signal ? { error: `stopped by ${signal}` } : {}),
        }),
      );
    });
  }

  /**
   * Sends the prompt to its space's agent's inbox (starting the agent first if the space has none)
   * and waits for the turn it was delivered in to end; its last agent message is the output.
   */
  private async runPrompt(
    task: Task,
    text: string,
    running: Running,
    { entry, byUser }: { entry: string; byUser: boolean },
  ): Promise<Outcome> {
    const sessionId = (await this.opts.spaceAgents.start(task.spaceId)).id;
    return this.waitFor(
      sessionId,
      running,
      () =>
        this.opts.chain.send({
          id: entry,
          to: sessionId,
          from: null,
          kind: "task",
          task: task.id,
          taskName: task.name,
          showInWhatsNew: task.showInWhatsNew,
          ...(byUser && { byUser }),
          request: task.request,
          text,
        }).id,
    );
  }

  /** How the turn that delivers the inbox entry `send` gives the id of ends. */
  private async waitFor(sessionId: string, running: Running, send: () => string): Promise<Outcome> {
    const { agents, inbox } = this.opts;
    // The turn that delivered the entry is the run: entries go one at a time, between turns. Chain
    // marks the entry delivered as soon as the prompt is taken, which is before its turn can end
    // (that takes a reply from the agent process).
    let entryId: string | undefined;
    const delivered = () => inbox.of(sessionId).some((e) => e.id === entryId && e.deliveredAt);
    let off = () => {};
    let offInbox = () => {};
    const ended = new Promise<Outcome>((resolve) => {
      running.cancel = (why) => resolve({ outcome: "failed", prompted: sessionId, error: why });
      // Cancelled from the space's queue before it was delivered. Checked once the change is done, so
      // removing the task or ending the agent, which also take it out, give their own reason.
      offInbox = inbox.onChange(() =>
        setImmediate(() => {
          if (entryId && !inbox.of(sessionId).some((e) => e.id === entryId))
            resolve({ outcome: "failed", prompted: sessionId, error: "its prompt was cancelled" });
        }),
      );
      off = agents.on((e) => {
        if (e.type === "host_up" || e.id !== sessionId) return;
        if (e.type === "ended")
          return resolve({ outcome: "failed", prompted: sessionId, error: "the agent was ended" });
        if (!delivered()) return;
        if (e.type === "turn_end") resolve(turnOutcome(sessionId, e.stopReason, agents.lastMessage(sessionId)));
        else if (e.type === "crashed")
          resolve({ outcome: "failed", prompted: sessionId, error: `the session crashed: ${e.reason}` });
      });
    });
    try {
      entryId = send();
      return await ended;
    } finally {
      off();
      offInbox();
    }
  }

  /** Posts the run's result to its Result to space's queue, if it has one. */
  private async sendOutput(task: Task, result: Outcome) {
    if (!task.output) return;
    const how =
      result.outcome === "ok"
        ? "succeeded"
        : `failed${result.exitCode != null ? ` (exit code ${result.exitCode})` : ""}${result.error ? `: ${result.error}` : ""}`;
    const ran = result.prompted ? this.opts.agents.get(result.prompted) : undefined;
    try {
      this.opts.chain.send({
        to: (await this.opts.spaceAgents.start(task.output.spaceId)).id,
        from: null,
        kind: "task_output",
        task: task.id,
        taskName: task.name,
        request: task.request,
        // What another machine says, sent or refused as that machine's.
        ...(ran && isRemote(ran) && { fromHost: hostOf(ran), fromSpace: ran.spaceId }),
        // The turn it starts there counts as the task's, as a prompt's own turn does.
        showInWhatsNew: task.showInWhatsNew,
        text: `Task "${task.name}" (${task.id}) ${how}.${result.output ? `\n\n${result.output}` : ""}`,
      });
    } catch (e) {
      this.record(task.id, { type: "error", message: `can't send the output: ${(e as Error).message}` });
    }
  }

  private record(id: string, payload: ActivityPayload) {
    this.opts.activity.record(taskLog(id), payload);
  }

  private save() {
    writeJsonFile(this.file, this.tasks);
  }
}

/** Stops a run's process, if it has one: its whole process group, so what `sh` started stops too. */
function stopProcess(running: Running | undefined) {
  const pid = running?.child?.pid;
  try {
    if (pid) process.kill(-pid, "SIGTERM");
  } catch (e) {
    // It may have exited just now.
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
}
