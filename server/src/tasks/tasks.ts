import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ActivityEvent,
  type ActivityPayload,
  asks,
  CreateTaskRequest,
  type Marker,
  Task,
  type TaskView,
  taskLog,
  withoutMarkers,
} from "@meatspace/shared";
import { z } from "zod";
import type { ActivityLog } from "../activity/log";
import { summarize } from "../activity/log";
import type { AgentManager } from "../agents/manager";
import {
  hostOf,
  isMeatspaceHost,
  isRemote,
  linkOrigin,
  meatspaceHost,
  originOf,
  readOrigin,
} from "../agents/off-machine";
import type { Chain } from "../chain/chain";
import type { InboxStore } from "../chain/inbox";
import type { RunnableWorkflow } from "../flows/run";
import { type Arrival, addNew, type SpaceState } from "../handover/state";
import type { HostWork } from "../hosts/work";
import { writeJsonFile } from "../json-file";
import { AnswerError, DisconnectedError, plain } from "../machines/link";
import { cronEvery } from "../schedule/cron";
import type { Scheduler } from "../schedule/scheduler";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceFolders } from "../spaces/folders";
import type { SpaceStore } from "../spaces/store";
import type { CommandRun } from "./command";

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
  /** Why a task isn't run for the link whose user wrote it, if it isn't (see linked/scheduled.ts). */
  linkRefuses?: (task: Task) => string | undefined;
  /** Whether a space is being moved to another machine, when its commands wait. */
  moving?: (spaceId: string) => boolean;
};

/** Why a command is stopped as the server exits, which its run says as any run cut off does. */
const EXITING = "exiting";

const jobId = (id: string) => `task:${id}`;

type Outcome = {
  outcome: "ok" | "failed";
  /** The session a prompt went to. */
  prompted?: string;
  output?: string;
  exitCode?: number | null;
  error?: string;
  /** The other machine a command ran on, if it answered from one. */
  fromHost?: string;
};
type CommandAction = Extract<Task["action"], { kind: "process" }>;
type Fields = Omit<Task, "id" | "createdAt" | "request" | "machine" | "fromHost" | "link">;
/** Who asks for a task to be saved, and on what leave. */
export type Saving = {
  /** The machine the user was asked about, for an agent's command. It's refused if the space has moved meanwhile. */
  approvedFor?: string | undefined;
  /** The agent on another machine that asks (see originOf). */
  writer?: string | undefined;
  /** The link whose user asks. */
  link?: string | undefined;
};
/** A run that the server's end cut off. */
const CUT_OFF: Outcome = { outcome: "failed", error: "Meatspace restarted during the run" };

/** Why a run isn't done though its turn ended: its prompt wasn't to be acted on, and the agent asked the user. */
const HELD =
  "the agent asked you instead of doing it, because the prompt's author may only chat here. Edit the prompt to make it yours";

/** `held`: whether the agent was told not to act on the prompt. `needs`: what its reply said of needing the user. */
function turnOutcome(
  prompted: string,
  stopReason: string,
  output?: string,
  { held, needs }: { held?: boolean; needs?: Marker | undefined } = {},
): Outcome {
  // Without a marker, a question at the end is all there is to go by.
  const declined = stopReason === "end_turn" && held && (needs === "you" || (!needs && !!output && asks(output)));
  const ok = stopReason === "end_turn" && !declined;
  return {
    outcome: ok ? "ok" : "failed",
    prompted,
    ...(output ? { output: withoutMarkers(output) } : {}),
    ...(ok ? {} : { error: declined ? HELD : `the turn stopped: ${stopReason}` }),
  };
}

/** How the turn that delivered the inbox entry ended, if the session's log has its end. */
function endInLog(log: readonly ActivityEvent[], session: string, entry: string, held: boolean): Outcome | undefined {
  const from = log.findIndex((e) => e.type === "prompt" && e.entry === entry);
  if (from < 0) return undefined;
  const turn = log.slice(from);
  const i = turn.findIndex((e) => e.type === "turn_telling");
  const end = turn[i];
  if (end?.type !== "turn_telling") return undefined;
  const said = turn.slice(0, i).findLast((e) => e.type === "message" && e.role === "agent");
  return turnOutcome(session, end.stopReason, said?.type === "message" ? said.text : undefined, {
    held,
    needs: end.needs,
  });
}

/** A run going: what stops its command, or how to end a prompt run's wait. */
type Running = { stop?: AbortController; cancel?: (why: string) => void };

/** A task as it's handed over. */
export const MovedTask = Task.extend({
  /** When its clock last ran, or was set (ms). */
  clock: z.number().optional(),
  /** Its command was saved for another machine than the one its space is on. */
  elsewhere: z.boolean().optional(),
});
export type MovedTask = z.infer<typeof MovedTask>;

/** What a handed task does here: its workflow's id and `/name` as they are here, its folder checked. */
const arrivingAction = (
  action: Task["action"],
  { flow, folder, words }: { flow: string | undefined; folder: Arrival["folder"]; words: Arrival["words"] },
): Task["action"] => {
  if (action.kind === "workflow") return { ...action, workflow: flow ?? action.workflow };
  if (action.kind === "prompt") return { ...action, text: words(action.text) };
  return action.cwd ? { ...action, cwd: folder(action.cwd) } : action;
};

/** The machine a command was saved for. */
export const savedFor = (task: Pick<Task, "machine">) => task.machine ?? meatspaceHost();

const machineName = (host: string) => (isMeatspaceHost(host) ? "Meatspace's machine" : host);

/** Whether the task still says what it did: its name and its prompt, command or workflow. */
const sameWords = (fields: Fields, old: Task) => {
  const words = ({ name, action }: Fields) =>
    JSON.stringify([
      name,
      action.kind,
      action.kind === "prompt" ? action.text : action.kind === "process" ? action.command : action.workflow,
    ]);
  return words(fields) === words(old);
};

const sameTarget = (fields: Fields, old: Task) =>
  fields.spaceId === old.spaceId && fields.output?.spaceId === old.output?.spaceId;

/** An inbox entry's origin, for what another machine's agent wrote into the task. */
const writtenOn = ({ fromHost, spaceId }: Task) =>
  fromHost && { fromHost, fromSpace: readOrigin(fromHost).spaceId ?? spaceId };

/** What an inbox entry says of the link whose user wrote the task, which other links aren't shown it for. */
const writtenOver = ({ link }: Task) => link && { link };

/** Whether the request's command, its folder or its space differ from the task's, which saves it anew. */
const newlySet = (fields: Fields, old: Task) =>
  fields.action.kind === "process" &&
  (old.action.kind !== "process" ||
    fields.action.command !== old.action.command ||
    fields.action.cwd !== old.action.cwd ||
    fields.spaceId !== old.spaceId);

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
    let result = sent.deliveredAt
      ? endInLog(activity.events(sent.to), sent.to, entry, this.opts.chain.heldTo(entry, sent.to))
      : undefined;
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

  /** `request`: the request on the tracker it's made for. */
  create(
    req: CreateTaskRequest,
    { request, approvedFor, writer, link }: Saving & { request?: string | undefined } = {},
  ): TaskView {
    const fields = this.checked(CreateTaskRequest.parse(req));
    const task: Task = {
      ...fields,
      ...(fields.action.kind === "process" && { machine: this.newMachine(fields, approvedFor) }),
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      ...(request && { request }),
      ...(writer && { fromHost: writer }),
      ...(link && { link }),
    };
    this.tasks = [...this.tasks, task];
    this.save();
    this.schedule(task);
    return this.view(task);
  }

  /**
   * Replaces the task's fields; a run going carries on. Only what changed is checked, so an
   * orphaned task can still be disabled or edited. A command stays the machine's it was saved for unless it, its
   * folder or its space change. `limited`: the writer is an agent without full access.
   */
  replace(
    id: string,
    req: CreateTaskRequest,
    { approvedFor, writer, link, limited = !!writer }: Saving & { limited?: boolean } = {},
  ): TaskView {
    const old = this.find(id);
    const { createdAt, request } = old;
    const fields = this.checked(CreateTaskRequest.parse(req), old);
    const machine = newlySet(fields, old) ? this.newMachine(fields, approvedFor) : old.machine;
    // Its words stay their writer's until someone else changes them; a limited one that sends them elsewhere makes them its own.
    const kept = sameWords(fields, old) && (!limited || sameTarget(fields, old));
    const fromHost = kept ? old.fromHost : writer;
    const over = sameWords(fields, old) && (!link || sameTarget(fields, old)) ? old.link : link;
    return this.put({
      ...(fromHost && { fromHost }),
      ...(over && { link: over }),
      ...fields,
      id,
      createdAt,
      ...(request && { request }),
      ...(fields.action.kind === "process" && machine && { machine }),
    });
  }

  /** Saves a command for the machine its space is on now. Only the user's to ask for. */
  runHere(id: string): TaskView {
    const task = this.find(id);
    if (task.action.kind !== "process") throw new TaskError("only a command is saved for a machine");
    if (!this.opts.spaces.has(task.spaceId)) throw new TaskError(`no space ${task.spaceId}`);
    this.commandsOn(this.machineOf(task.spaceId));
    this.resolved(task.action, this.machineOf(task.spaceId));
    return this.put({ ...task, machine: this.machineOf(task.spaceId) });
  }

  private put(task: Task): TaskView {
    this.tasks = this.tasks.map((t) => (t.id === task.id ? task : t));
    this.save();
    this.schedule(task);
    return this.view(task);
  }

  /** The machine the space is on, which is where a command saved now runs. */
  machineOf(spaceId: string): string {
    return hostOf(this.opts.spaces.has(spaceId) ? this.opts.spaces.get(spaceId).settings : undefined);
  }

  private newMachine({ spaceId }: Fields, approvedFor?: string): string {
    const machine = this.machineOf(spaceId);
    if (approvedFor !== undefined && approvedFor !== machine)
      throw new TaskConflictError("the space moved to another machine meanwhile: try again");
    return machine;
  }

  /**
   * Whether the task's command doesn't run where its space is now. One that names its folder on Meatspace's machine
   * goes on there wherever its space is: every agent that can set one up can run commands there.
   */
  private held(task: Task): boolean {
    if (task.action.kind !== "process" || !this.opts.spaces.has(task.spaceId)) return false;
    const machine = savedFor(task);
    return machine !== this.machineOf(task.spaceId) && !(isMeatspaceHost(machine) && task.action.cwd);
  }

  /** Stops the command that's running for the task. */
  stop(id: string) {
    this.find(id);
    const running = this.running.get(id);
    if (!running?.stop) throw new TaskConflictError("no command of the task is running");
    running.stop.abort();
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
    running?.stop?.abort();
  }

  /** Stops every command running, e.g. as the server exits: they run in their own groups, so nothing else would. */
  stopAll() {
    for (const running of this.running.values()) running.stop?.abort(EXITING);
  }

  /** The spaces of the shell commands running now, which end with this server. */
  commandsRunning(): string[] {
    return this.tasks.filter((t) => this.running.get(t.id)?.stop).map((t) => t.spaceId);
  }

  /** Runs the task now, in the background. */
  runNow(id: string, { byUser = false } = {}) {
    const task = this.find(id);
    if (!task.enabled) throw new TaskConflictError("the task is disabled");
    if (this.opts.onHold && !byUser) throw new TaskConflictError("Meatspace is on hold: only the user can run a task");
    if (this.running.has(id)) throw new TaskConflictError("the task is already running");
    void this.run(task, "now", byUser);
  }

  /**
   * Where a command of space `spaceId` runs on `machine`, as far as Meatspace knows: `cwd`, checked, else the space's
   * folder, which it may not know yet of another machine.
   */
  folderOf(spaceId: string, cwd?: string, machine = this.machineOf(spaceId)): string | undefined {
    try {
      if (cwd) return this.opts.agents.resolveFolder(cwd, machine);
      if (isMeatspaceHost(machine)) return this.opts.folders.ensure(spaceId);
      return this.opts.spaces.get(spaceId).settings.folder?.path;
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
  private checked(fields: Fields, old?: Task) {
    const same = (a: unknown, b: unknown) => old !== undefined && JSON.stringify(a) === JSON.stringify(b);
    const { spaceId, action, output } = fields;
    if (!same(spaceId, old?.spaceId) && !this.opts.spaces.has(spaceId)) throw new TaskError(`no space ${spaceId}`);
    // An unchanged folder is already a real one under the roots, checked again at each run.
    if (action.kind === "process" && (!old || newlySet(fields, old)))
      action.cwd = this.resolved(action, this.machineOf(spaceId));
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

  /** The command's folder as `machine` can have it, if it names one. */
  private resolved({ cwd }: CommandAction, machine: string): string | undefined {
    try {
      return cwd && this.opts.agents.resolveFolder(cwd, machine);
    } catch (e) {
      throw new TaskError((e as Error).message);
    }
  }

  /** What runs a command on `machine`. */
  private commandsOn(machine: string): NonNullable<HostWork["run"]> {
    const run = this.opts.agents.workOn(machine)?.run;
    if (!run) throw new TaskError(`commands on ${machine} need Meatspace's client there`);
    return run;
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
      held: this.held(task),
      orphaned,
    };
  }

  private schedule(task: Task) {
    const { scheduler } = this.opts;
    if (!task.enabled) return scheduler.remove(jobId(task.id));
    scheduler.set(jobId(task.id), cronEvery(task.schedule), () => {
      const current = this.tasks.find((t) => t.id === task.id);
      if (!current) return;
      const held = this.opts.spaces.held(current.spaceId);
      void this.run(current, "schedule");
      // Held for a hand-over, its clock stays: the time goes along, or runs here if that's given up.
      return !held;
    });
  }

  /** One run: skipped if one is going; recorded in the task's log, and its result sent on. */
  private async run(task: Task, trigger: "schedule" | "now", byUser = false) {
    if (this.running.has(task.id)) {
      this.record(task.id, { type: "task_run_ended", outcome: "skipped" });
      return;
    }
    // A space that's being handed over, or was, runs only where it went.
    const refused = this.opts.spaces.held(task.spaceId) ?? this.opts.linkRefuses?.(task);
    if (refused) return this.refuse(task.id, trigger, refused);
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

  /** A run that isn't started: only its log says so, as sending a result would take its words where they can't go. */
  private refuse(id: string, trigger: "schedule" | "now", error: string) {
    this.lastRuns.set(id, Date.now());
    this.record(id, { type: "task_run_started", trigger });
    this.ended(id, { outcome: "failed", error });
  }

  private ended(id: string, { output, ...rest }: Outcome) {
    this.lastOutcomes.set(id, rest.outcome);
    this.record(id, { type: "task_run_ended", ...rest, ...(output ? { output: summarize(output) } : {}) });
  }

  private async conclude(task: Task, result: Outcome) {
    this.ended(task.id, result);
    if (this.tasks.some((t) => t.id === task.id)) await this.sendOutput(task, result);
  }

  private async runProcess(task: Task, action: CommandAction, running: Running): Promise<Outcome> {
    const machine = savedFor(task);
    if (this.held(task))
      throw new TaskError(
        `it was saved for ${machineName(machine)}, and its space is on ${machineName(this.machineOf(task.spaceId))} now: open the schedule to run it there`,
      );
    // What it did to the folder after it was copied would stay behind.
    if (this.opts.moving?.(task.spaceId)) throw new TaskError("its space is being moved to another machine");
    const run = this.commandsOn(machine);
    running.stop = new AbortController();
    const { signal } = running.stop;
    const here = isMeatspaceHost(machine);
    try {
      await this.opts.agents.wakeHost(machine);
      // Checked again: the folder may have changed (say, into a symlink out of the roots) since. Another machine checks
      // its own.
      let cwd = action.cwd;
      if (here) cwd = cwd ? this.opts.agents.resolveFolder(cwd, machine) : this.opts.folders.ensure(task.spaceId);
      const at = cwd ?? (await this.opts.folders.agentFolder(task.spaceId));
      const timeoutMs = action.timeoutMinutes && action.timeoutMinutes * 60_000;
      const ran = await run({ command: action.command, cwd: at, signal, ...(timeoutMs && { timeoutMs }) });
      return { ...commandOutcome(ran, action), ...(!here && { fromHost: this.saidOn(machine, task) }) };
    } catch (e) {
      if (signal.aborted) return signal.reason === EXITING ? CUT_OFF : { outcome: "failed", error: "it was stopped" };
      // Meatspace's own words, unlike what a machine answers.
      const ours = here || e instanceof DisconnectedError || (e instanceof AnswerError && e.status === 404);
      return {
        outcome: "failed",
        error: whyNotRun(e, machine),
        ...(!ours && { fromHost: this.saidOn(machine, task) }),
      };
    }
  }

  /** Who a command's words are kept as: the machine, or its space where that may do less. */
  private saidOn(machine: string, { spaceId }: Task) {
    return this.opts.chain.originIn(machine, spaceId);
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
          ...writtenOn(task),
          ...writtenOver(task),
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
        // A new conversation takes over what still waits, so the run goes on there.
        if (e.type === "ended" && e.replacedBy && inbox.of(e.replacedBy).some((x) => x.id === entryId)) {
          sessionId = e.replacedBy;
          return;
        }
        if (e.type === "ended")
          return resolve({ outcome: "failed", prompted: sessionId, error: "the agent was ended" });
        if (!delivered()) return;
        if (e.type === "turn_end") {
          const held = this.opts.chain.heldTo(entryId as string, sessionId);
          resolve(turnOutcome(sessionId, e.stopReason, agents.lastMessage(sessionId), { held, needs: e.needs }));
        } else if (e.type === "crashed")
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
        ...writtenOn(task),
        ...writtenOver(task),
        // What another machine says, sent or refused as that machine's.
        ...(ran && isRemote(ran) && { fromHost: originOf(ran), fromSpace: ran.spaceId }),
        ...(result.fromHost && { fromHost: result.fromHost, fromSpace: task.spaceId }),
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

  /** See handover/state.ts. They arrive on or off as they were, with their clocks, and are then this machine's. */
  handover(): SpaceState<MovedTask[]> {
    return {
      schema: z.array(MovedTask),
      export: ({ spaces }) =>
        this.tasks
          .filter((t) => spaces.has(t.spaceId))
          .map((t) => {
            const clock = this.opts.scheduler.lastRun(jobId(t.id));
            // One saved for another machine than its space's doesn't run on the one that takes the space.
            const elsewhere = t.action.kind === "process" && savedFor(t) !== this.machineOf(t.spaceId);
            return { ...t, ...(clock !== undefined && { clock }), ...(elsewhere && { elsewhere }) };
          }),
      import: (part, { spaces, origin, from, folder, workflow, words }) => {
        const arriving = part
          .filter((t) => spaces.has(t.spaceId) && !this.tasks.some((kept) => kept.id === t.id))
          .map(({ machine: _, link, request: __, fromHost, output, action, clock, elsewhere, ...t }) => {
            const flow = action.kind === "workflow" ? workflow(action.workflow) : undefined;
            const written = fromHost === undefined ? undefined : origin(fromHost, t.spaceId);
            const there = link ? linkOrigin(from, "user") : written;
            return {
              ...t,
              action: arrivingAction(action, { flow, folder, words }),
              // On stays on, but for one with nothing to run here.
              enabled: t.enabled && !elsewhere && (action.kind !== "workflow" || flow !== undefined),
              clock,
              ...(there && { fromHost: there }),
              ...(output && spaces.has(output.spaceId) && { output }),
            };
          });
        // The clocks first: cut off between the two, the next try sets them again.
        for (const t of arriving)
          if (t.enabled && t.clock !== undefined) this.opts.scheduler.since(jobId(t.id), t.clock);
        const tasks = arriving.map(({ clock: _, ...t }) => t);
        this.tasks = addNew(this.tasks, tasks, (t) => t.id);
        this.save();
        for (const t of tasks) this.schedule(t);
      },
      drop: ({ spaces }) => {
        for (const t of this.tasks) if (spaces.has(t.spaceId)) this.opts.scheduler.remove(jobId(t.id));
        this.tasks = this.tasks.filter((t) => !spaces.has(t.spaceId));
        this.save();
      },
    };
  }

  /** Switches off the schedules of spaces that were handed over. */
  switchOff(spaces: ReadonlySet<string>) {
    for (const task of this.tasks) if (spaces.has(task.spaceId) && task.enabled) this.put({ ...task, enabled: false });
  }
}

function commandOutcome(ran: CommandRun, { timeoutMinutes }: CommandAction): Outcome {
  const why = ran.timedOut
    ? `stopped after ${timeoutMinutes} ${timeoutMinutes === 1 ? "minute" : "minutes"}`
    : ran.signal && `stopped by ${ran.signal}`;
  return {
    outcome: ran.code === 0 && !ran.timedOut ? "ok" : "failed",
    output: ran.output,
    exitCode: ran.code,
    ...(why && { error: why }),
  };
}

/** Why a command didn't run to its end, as the run says it. */
function whyNotRun(e: unknown, machine: string): string {
  if (e instanceof AnswerError && e.status === 404)
    return `update Meatspace's client on ${machine} to run commands there`;
  if (e instanceof DisconnectedError)
    return `${machine} is offline or the connection to it was lost, which stops a command there`;
  return plain((e as Error).message);
}
