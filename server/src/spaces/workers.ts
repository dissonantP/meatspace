import {
  DEFAULT_AGENT_CLI,
  LOCAL_HOST,
  NewSpaceName,
  RoleId,
  type SpaceFolder,
  SpaceFolderChoice,
} from "@meatspace/shared";
import { z } from "zod";
import type { AgentManager } from "../agents/manager";
import { callerMode } from "../agents/modes";
import { type Chain, ChainError } from "../chain/chain";
import type { RoleStore } from "../roles/store";
import type { SpaceAgents } from "./agent";
import type { SpaceFolders } from "./folders";
import type { SpaceStore } from "./store";

/** What an agent gives to start a worker; the start_worker tool's arguments. */
export const WorkerRequest = z.object({
  name: NewSpaceName,
  role: RoleId.optional().describe("defaults to the app's default role"),
  brief: z.string().min(1),
  folder: SpaceFolderChoice,
});
export type WorkerRequest = z.infer<typeof WorkerRequest>;

export type StartedWorker = { spaceId: string; sessionId: string; folder?: SpaceFolder };

/** What start_worker answers when making the worker is slow (a big worktree on a busy disk): it carries on, and the caller is told when it's done. */
export type StartingWorker = { status: "starting"; note: string };

export type SpaceWorkersOptions = {
  spaces: SpaceStore;
  folders: SpaceFolders;
  spaceAgents: SpaceAgents;
  agents: AgentManager;
  chain: Chain;
  roles: RoleStore;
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
   * mode (so its mode never gets more than the caller's), on the caller's own host, where that mode
   * is allowed. Its folder can be any the host allows, as in the new-space form.
   */
  async start(callerId: string, req: WorkerRequest): Promise<StartedWorker | StartingWorker> {
    const { chain } = this.opts;
    // As it's called: by the time the worker is made, the caller's turn may be about something else.
    const asks = chain.asksOf(callerId);
    const work = this.make(callerId, req, asks);
    let timer: NodeJS.Timeout | undefined;
    const slow = new Promise<"slow">((resolve) => {
      timer = setTimeout(() => resolve("slow"), this.opts.patience ?? 20_000);
    });
    const first = await Promise.race([work, slow]).finally(() => clearTimeout(timer));
    if (first !== "slow") return first;
    // Slow: it goes on, and its outcome comes to the caller as a message from Meatspace.
    const tell = (text: string) => {
      try {
        chain.send({ to: callerId, from: null, kind: "message", text, asks });
      } catch (e) {
        console.error("telling an agent its worker's outcome:", e);
      }
    };
    work.then(
      (w) =>
        tell(
          `Your worker "${req.name}" is ready: space ${w.spaceId}, session ${w.sessionId}${w.folder?.path ? `, folder ${w.folder.path}` : ""}. It has its brief.`,
        ),
      (e) => tell(`Your worker "${req.name}" didn't start: ${(e as Error).message}`),
    );
    return {
      status: "starting",
      note: "Making its folder is slow right now. It carries on, and you'll get a message with its space and session when it's ready (or why it failed).",
    };
  }

  private async make(
    callerId: string,
    { name, role, brief, folder }: WorkerRequest,
    asks: string[],
  ): Promise<StartedWorker> {
    const { spaces, folders, spaceAgents, agents, chain, roles } = this.opts;
    const caller = agents.get(callerId);
    if (!caller?.spaceId) throw new ChainError("you aren't a space's agent, so there's no space to start workers in");
    // Checked before the space and its folder are made.
    if (role !== undefined) roles.load(role);
    const mode = callerMode(caller);
    const space = await folders.create(
      spaces.withDefaults({
        parentId: caller.spaceId,
        createdBy: caller.spaceId,
        name,
        settings: {
          folder,
          ...(role !== undefined && { role }),
          permissionMode: mode,
          // A worker runs on the CLI of the agent that starts it.
          agentCli: caller.cli ?? DEFAULT_AGENT_CLI,
          host: caller.host ?? LOCAL_HOST,
        },
      }),
    );
    const session = await spaceAgents.start(space.id).catch((e) => {
      throw new ChainError(`made the space ${space.id}, but its agent didn't start: ${(e as Error).message}`);
    });
    chain.send({ to: session.id, from: callerId, kind: "brief", text: brief, asks });
    return { spaceId: space.id, sessionId: session.id, folder: spaces.get(space.id).settings.folder };
  }
}
