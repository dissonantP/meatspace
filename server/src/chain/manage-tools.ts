import {
  type AgentSession,
  type CreateSpaceRequest,
  DEFAULT_AGENT_CLI,
  HostId,
  type Space,
  type SpaceDeleted,
  SpaceFolderChoice,
  SpaceId,
} from "@meatspace/shared";
import { z } from "zod";
import { type AppApi, callApi } from "../agent-api/call";
import type { AgentManager } from "../agents/manager";
import { LINK_ADDRESS, type Linking } from "../linked/linking";
import type { Tracker } from "../requests/tracker";
import type { AcrossMachines } from "../spaces/across-machines";
import type { SpaceAgents } from "../spaces/agent";
import type { SpaceStore } from "../spaces/store";
import { ChainError } from "./chain";
import type { Tool } from "./tools";
import { TaskHanded } from "./tracker-tool";

type ManageToolsOptions = {
  tool: Tool;
  mine: () => AgentSession;
  space: (id: string) => Space;
  spaces: SpaceStore;
  spaceAgents: SpaceAgents;
  agents: AgentManager;
  tracker: Tracker;
  /** For making and deleting spaces, which go through the app's routes so their checks apply; the tools are left out without it. */
  api?: AppApi;
  /** Whether the space is on a machine the caller may not act on, where it can only do what `across` allows. */
  elsewhere: (spaceId: string) => boolean;
  across: AcrossMachines;
  /** The links to other Meatspaces, whose workers are deleted here too. */
  linking?: Linking | undefined;
  /**
   * For an agent without full access, which only has its own machine: whether it may make spaces there (their names are
   * read by others), and what refuses a machine that has done too much.
   */
  limited?: { create: boolean; within: () => void };
};

/** Makes and deletes spaces as session `self`, through the app's API; a refusal is the tool's error, in the route's words. */
export const spaceCalls = (api: AppApi, self: () => string) => {
  const call = async (method: "POST" | "DELETE", path: string, body?: unknown) => {
    const res = await callApi(api, self(), { method, path, body });
    if (res.status >= 400)
      throw new ChainError((res.body as { error?: string } | undefined)?.error ?? `failed with status ${res.status}`);
    return res.body;
  };
  return {
    create: async (space: CreateSpaceRequest) => (await call("POST", "/api/spaces", space)) as Space,
    /** What was kept of the folders Meatspace made. */
    delete: async (id: string, files?: boolean) =>
      ((await call("DELETE", `/api/spaces/${id}${files ? "?files=true" : ""}`)) as SpaceDeleted | undefined)?.kept,
  };
};

/** What create_space answers of a space. */
export const spaceMade = ({ id, name, settings: { folder } }: Space) => ({
  spaceId: id,
  name,
  ...(folder && { folder }),
});

/** Registers list_hosts, for finding where a space can be made. */
export const hostsTool = (tool: Tool, across: AcrossMachines, mine: () => AgentSession) =>
  tool(
    "list_hosts",
    "The machines you can make spaces on (create_space, start_worker), and the folders on each that a space's folder has to be in. The user's setting says which agents may use which machines; `note` says so when it leaves some out.",
    {},
    () => across.hosts(mine()),
    "freely",
  );

/**
 * The tools for managing the spaces below an agent's own: create, sleep, wake, cancel and delete. They act only on
 * spaces under the caller's space (never its own, nor others), so an agent can't put another branch's agents to sleep
 * or delete its work. Creating and deleting go through the app's API, which keeps a new space to the caller's
 * permission mode, and other machines to what the user's setting allows (AcrossMachines).
 */
export function manageTools(opts: ManageToolsOptions) {
  const { tool, mine, space, spaces, spaceAgents, agents, tracker, api, elsewhere, across, linking, limited } = opts;
  const OWN_MACHINE = limited ? " Only spaces on your own machine." : "";
  /** The space `spaceId` if it's below the caller's own space. */
  const below = (spaceId: string, verb: string) => {
    space(spaceId);
    const own = mine().spaceId;
    if (!own) throw new ChainError("you aren't a space's agent");
    if (spaceId === own) throw new ChainError(`that's your own space: you can't ${verb} it`);
    if (!spaces.subtree(own).has(spaceId))
      throw new ChainError(`space ${spaceId} isn't below yours, so you can't ${verb} it`);
    return spaceId;
  };
  const belowHere = (spaceId: string, verb: string) => {
    limited?.within();
    if (elsewhere(below(spaceId, verb)))
      throw new ChainError(`space ${spaceId} is on another machine, so you can't ${verb} it: only message it`);
    return spaceId;
  };
  const stateOf = (spaceId: string) => ({ spaceId, state: spaceAgents.stateOf(spaceId).state });

  tool(
    "sleep_agent",
    "Put the idle agent of a space below yours to sleep, freeing its memory (a message or wake_agent wakes it). Refused while it's working or waiting on an answer." +
      OWN_MACHINE,
    { spaceId: SpaceId },
    async ({ spaceId }) => {
      const id = spaceAgents.mustOf(belowHere(spaceId, "sleep")).id;
      await agents.sleepNow(id);
      return stateOf(spaceId);
    },
    "freely",
  );
  tool(
    "wake_agent",
    "Wake the sleeping agent of a space below yours, or restart a crashed one, without sending it anything. A space with no agent yet gets one from message_agent." +
      OWN_MACHINE,
    { spaceId: SpaceId },
    async ({ spaceId }) => {
      await agents.wake(spaceAgents.mustOf(belowHere(spaceId, "wake")).id);
      return stateOf(spaceId);
    },
    "freely",
  );
  tool(
    "cancel_turn",
    "Cancel the turn the agent of a space below yours is working on." + OWN_MACHINE,
    { spaceId: SpaceId },
    async ({ spaceId }) => {
      await spaceAgents.cancel(belowHere(spaceId, "cancel"));
      return stateOf(spaceId);
    },
  );
  if (!limited) hostsTool(tool, across, mine);
  if (!api) return;
  const spacesApi = spaceCalls(api, () => mine().id);
  const createSpace = () =>
    tool(
      "create_space",
      "Make a new space with no agent, under your own space or one below it. Message it with message_agent to start its agent, which runs in your permission mode; its preamble shows in the new space's chat right away as context, and goes on top of that first message. With `host` it's on another machine, if the user's setting lets agents do that (list_hosts says so). Its agent runs on the same agent CLI as you, which has to be installed there." +
        (limited ? " From your machine: only on it, without `preamble`, `role` or `task`." : ""),
      {
        name: z.string().min(1),
        parentId: SpaceId.optional().describe("defaults to your own space"),
        description: z.string().optional().describe("what it's for"),
        preamble: z
          .string()
          .optional()
          .describe(
            "context for the new space: shown in its chat at once, and put on top of the first message that starts its agent",
          ),
        role: z.string().optional().describe("a role from list_roles"),
        folder: SpaceFolderChoice.optional().describe("on its own machine; defaults to a new folder"),
        host: HostId.optional().describe("the machine it's on, from list_hosts; defaults to its parent's"),
        // Without full access it has no tracker to hand a task over from.
        task: limited ? TaskHanded.refine((t) => t === undefined, "not from your machine") : TaskHanded,
      },
      async ({ name, parentId, description, preamble, role, folder, host, task }) => {
        const own = mine().spaceId;
        if (!own) throw new ChainError("you aren't a space's agent");
        const parent = parentId ?? own;
        if (!spaces.subtree(own).has(space(parent).id))
          throw new ChainError(`space ${parent} isn't yours or below yours, so you can't make spaces in it`);
        const request = tracker.handOver(mine().id, task);
        // On the CLI of the agent that makes it, like a worker.
        const settings = { description, preamble, role, folder, host, agentCli: mine().cli ?? DEFAULT_AGENT_CLI };
        const made = await spacesApi.create({ name, parentId: parent, settings });
        // It has no agent yet to be told by a message, and its first message may be the user's.
        const on = task === undefined ? undefined : request(made.id);
        if (on) tracker.resume(made.id, on);
        return spaceMade(made);
      },
    );
  if (limited?.create !== false) createSpace();
  tool(
    "delete_space",
    "Delete a space below yours with everything under it, ending their agents. Use it to close a finished worker. A worktree Meatspace made for it is removed with its branch unless it has uncommitted changes or unmerged commits (the result lists what was kept); other folders' files stay unless `files` is true and Meatspace made the folder. One on another machine: only if you, or a space you made, made it, while the user's setting lets agents make spaces there, and without `files`." +
      (limited
        ? " From your machine: only spaces on it, with everything under them on it too."
        : " A worker you had made on another Meatspace (`linked:…`): the same, and without `files`."),
    { spaceId: z.union([SpaceId, z.string().regex(LINK_ADDRESS)]), files: z.boolean().optional() },
    async ({ spaceId, files }) => {
      if (LINK_ADDRESS.test(spaceId)) {
        if (!linking || limited) throw new ChainError("you can't delete spaces on another Meatspace");
        if (files) throw new ChainError("you can't delete files across machines: leave out `files`");
        return linking.removeWorker(mine(), spaceId);
      }
      below(spaceId, "delete");
      const spaceCount = spaces.subtree(spaceId).size;
      const kept = await spacesApi.delete(spaceId, files);
      return { deleted: spaceCount, ...(kept && { kept }) };
    },
  );
}
