import { randomUUID } from "node:crypto";
import {
  DEFAULT_AGENT_CLI,
  HostId,
  NewSpaceName,
  RoleId,
  type SpaceFolder,
  SpaceFolderChoice,
} from "@meatspace/shared";
import { z } from "zod";
import { onceAnswered } from "../agents/holder/current-call";
import type { AgentManager } from "../agents/manager";
import { callerMode } from "../agents/modes";
import { hostOf } from "../agents/off-machine";
import { type Chain, ChainError } from "../chain/chain";
import { TaskHanded } from "../chain/tracker-tool";
import type { JobFile } from "../job-file";
import type { Tracker } from "../requests/tracker";
import type { RoleStore } from "../roles/store";
import type { AcrossMachines } from "./across-machines";
import type { SpaceAgents } from "./agent";
import type { SpaceFolders } from "./folders";
import type { SpaceStore } from "./store";

/** What an agent gives to start a worker; the start_worker tool's arguments. */
export const WorkerRequest = z.object({
  name: NewSpaceName,
  role: RoleId.optional().describe("defaults to the app's default role"),
  brief: z.string().min(1),
  folder: SpaceFolderChoice,
  host: HostId.optional().describe("the machine it runs on, from list_hosts; defaults to yours"),
  task: TaskHanded,
});
export type WorkerRequest = z.infer<typeof WorkerRequest>;

export type StartedWorker = { spaceId: string; sessionId: string; folder?: SpaceFolder };

/** What start_worker answers when making the worker is slow (a big worktree on a busy disk): it carries on, and the caller is told when it's done. */
export type StartingWorker = { status: "starting"; note: string };

/** A worker being made, until its caller has the outcome. */
export const WorkerJob = z.object({
  id: z.string(),
  callerId: z.string(),
  name: z.string(),
  request: z.string().optional(),
  spaceId: z.string().optional(),
  at: z.iso.datetime().optional(),
});
export type WorkerJob = z.infer<typeof WorkerJob>;

export type SpaceWorkersOptions = {
  spaces: SpaceStore;
  folders: SpaceFolders;
  spaceAgents: SpaceAgents;
  agents: AgentManager;
  chain: Chain;
  roles: RoleStore;
  tracker: Pick<Tracker, "requestOf" | "handOver">;
  jobs: JobFile<WorkerJob>;
  /** What agents may start on another machine, or from one. */
  across: Pick<AcrossMachines, "notCreate">;
  /** Runs what a planned stop waits for (see ToolCalls). */
  working: <T>(run: () => Promise<T>) => Promise<T>;
  /** How long start waits for the worker before answering that it's still starting (ms); on other machines Claude gives a tool call a minute. */
  patience?: number;
};

/**
 * The workers agents start. A worker isn't its own kind of thing: it's a child space of the
 * caller's space, made like any new space (defaults, any folder choice allowed on its host), whose
 * agent is started and given the caller's brief.
 */
export class SpaceWorkers {
  constructor(private readonly opts: SpaceWorkersOptions) {}

  /**
   * Starts a worker under the space whose agent `callerId` is. It runs in the caller's permission
   * mode (so its mode never gets more than the caller's), on the caller's own host unless
   * it names another and may (see AcrossMachines). Its folder can be any the host allows, as in the new-space form. `id`: the brief's in its inbox.
   */
  async start(
    callerId: string,
    req: WorkerRequest,
    id: string = randomUUID(),
  ): Promise<StartedWorker | StartingWorker> {
    const { tracker, jobs, working } = this.opts;
    // As it's called: by the time the worker is made, the caller's turn may be about something else.
    const at = new Date().toISOString();
    const job: WorkerJob = { id, callerId, name: req.name, request: tracker.requestOf(callerId), at };
    const requestIn = tracker.handOver(callerId, req.task);
    jobs.put(job);
    const work = working(() => this.make(job, req, requestIn));
    let timer: NodeJS.Timeout | undefined;
    const slow = new Promise<"slow">((resolve) => {
      timer = setTimeout(() => resolve("slow"), this.opts.patience ?? 20_000);
    });
    let first: StartedWorker | "slow";
    try {
      first = await Promise.race([work, slow]);
    } catch (e) {
      onceAnswered(() => jobs.remove(id));
      throw e;
    } finally {
      clearTimeout(timer);
    }
    if (first !== "slow") {
      onceAnswered(() => jobs.remove(id));
      return first;
    }
    // Slow: it goes on, and its outcome comes to the caller as a message from Meatspace.
    void working(() =>
      work.then(
        (w) =>
          this.tell(
            job,
            `is ready: space ${w.spaceId}, session ${w.sessionId}${w.folder?.path ? `, folder ${w.folder.path}` : ""}. It has its brief.`,
          ),
        (e) => this.tell(job, `didn't start: ${(e as Error).message}`),
      ),
    );
    return {
      status: "starting",
      note: "Making its folder is slow right now. It carries on, and you'll get a message with its space and session when it's ready (or why it failed).",
    };
  }

  /**
   * Tells the agents whose workers were being made when Meatspace stopped what came of them. `heldSince`: when a hold
   * since that stop began, if one did.
   */
  tellCutOff(heldSince?: string) {
    const { jobs, chain, agents, spaces } = this.opts;
    for (const job of jobs.cutOff) {
      const { id, callerId, spaceId, at = heldSince } = job;
      if (!agents.get(callerId)) {
        jobs.remove(id);
        continue;
      }
      const made = spaceId && spaces.has(spaceId) ? spaceId : undefined;
      if (made && chain.isSent(id)) this.tell(job, `is ready: space ${made}. It has its brief.`, at);
      else if (made)
        this.tell(
          job,
          `didn't start: Meatspace stopped meanwhile. Its space ${made} is there, but nobody has the brief.`,
          at,
        );
      else
        this.tell(
          job,
          "didn't start: Meatspace stopped meanwhile. A space for it may be there: check before you try again.",
          at,
        );
    }
  }

  /** Messages the caller what came of the job, which is over then. `at`: when it was cut off, if a stop did that. */
  private tell({ id, callerId, name, request }: WorkerJob, outcome: string, at?: string) {
    try {
      this.opts.chain.send({
        to: callerId,
        createdAt: at,
        from: null,
        kind: "message",
        text: `Your worker "${name}" ${outcome}`,
        request,
      });
      this.opts.jobs.remove(id);
    } catch (e) {
      console.error("telling an agent its worker's outcome:", e);
    }
  }

  private async make(
    job: WorkerJob,
    { name, role, brief, folder, host }: WorkerRequest,
    requestIn: (spaceId: string) => string | undefined,
  ): Promise<StartedWorker> {
    const { id, callerId } = job;
    const { spaces, folders, spaceAgents, agents, chain, roles, across } = this.opts;
    const caller = agents.get(callerId);
    if (!caller?.spaceId) throw new ChainError("you aren't a space's agent, so there's no space to start workers in");
    // Checked before the space and its folder are made.
    if (role !== undefined) roles.load(role);
    const asked = {
      parentId: caller.spaceId,
      name,
      settings: {
        folder,
        ...(role !== undefined && { role }),
        // A worker runs on the CLI of the agent that starts it.
        agentCli: caller.cli ?? DEFAULT_AGENT_CLI,
        host: host ?? hostOf(caller),
      },
    };
    const no = across.notCreate(caller, asked);
    if (no) throw new ChainError(no);
    const settings = { ...asked.settings, permissionMode: callerMode(caller, spaces) };
    const space = await folders.create(spaces.withDefaults({ ...asked, createdBy: caller.spaceId, settings }));
    this.opts.jobs.put({ ...job, spaceId: space.id });
    const session = await spaceAgents.start(space.id).catch((e) => {
      throw new ChainError(`made the space ${space.id}, but its agent didn't start: ${(e as Error).message}`);
    });
    chain.send({ id, to: session.id, from: callerId, kind: "brief", text: brief, request: requestIn(space.id) });
    return { spaceId: space.id, sessionId: session.id, folder: spaces.get(space.id).settings.folder };
  }
}
