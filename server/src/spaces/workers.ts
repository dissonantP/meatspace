import { LOCAL_HOST, NewSpaceName, RoleId, type SpaceFolder, SpaceFolderChoice } from "@meatspace/shared";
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

export type SpaceWorkersOptions = {
  spaces: SpaceStore;
  folders: SpaceFolders;
  spaceAgents: SpaceAgents;
  agents: AgentManager;
  chain: Chain;
  roles: RoleStore;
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
  async start(callerId: string, { name, role, brief, folder }: WorkerRequest): Promise<StartedWorker> {
    const { spaces, folders, spaceAgents, agents, chain, roles } = this.opts;
    const caller = agents.get(callerId);
    if (!caller?.spaceId) throw new ChainError("you aren't a space's agent, so there's no space to start workers in");
    // Checked before the space and its folder are made.
    if (role !== undefined) roles.load(role);
    const mode = callerMode(caller);
    const space = await folders.create(
      spaces.withDefaults({
        parentId: caller.spaceId,
        name,
        settings: {
          folder,
          ...(role !== undefined && { role }),
          permissionMode: mode,
          host: caller.host ?? LOCAL_HOST,
        },
      }),
    );
    const session = await spaceAgents.start(space.id).catch((e) => {
      throw new ChainError(`made the space ${space.id}, but its agent didn't start: ${(e as Error).message}`);
    });
    chain.send({ to: session.id, from: callerId, kind: "brief", text: brief });
    return { spaceId: space.id, sessionId: session.id, folder: spaces.get(space.id).settings.folder };
  }
}
