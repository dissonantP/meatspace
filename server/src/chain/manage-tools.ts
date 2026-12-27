import {
  type AgentSession,
  DEFAULT_AGENT_CLI,
  type Space,
  type SpaceDeleted,
  SpaceFolderChoice,
  SpaceId,
} from "@meatspace/shared";
import { z } from "zod";
import { type AppApi, callApi } from "../agent-api/call";
import type { AgentManager } from "../agents/manager";
import type { Tracker } from "../requests/tracker";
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
  /** Whether the space is on another machine, where agents can't act. */
  elsewhere: (spaceId: string) => boolean;
};

/**
 * The tools for managing the spaces below an agent's own: create, sleep, wake, cancel and delete. They act only on
 * spaces under the caller's space (never its own, nor others), so an agent can't put another branch's agents to sleep
 * or delete its work. Creating a space goes through the app's API, which keeps it to the caller's permission mode.
 */
export function manageTools(opts: ManageToolsOptions) {
  const { tool, mine, space, spaces, spaceAgents, agents, tracker, api, elsewhere } = opts;
  /** The space `spaceId` if it's below the caller's own space. */
  const below = (spaceId: string, verb: string) => {
    space(spaceId);
    const own = mine().spaceId;
    if (!own) throw new ChainError("you aren't a space's agent");
    if (spaceId === own) throw new ChainError(`that's your own space: you can't ${verb} it`);
    if (!spaces.subtree(own).has(spaceId))
      throw new ChainError(`space ${spaceId} isn't below yours, so you can't ${verb} it`);
    if (elsewhere(spaceId))
      throw new ChainError(`space ${spaceId} is on another machine, so you can't ${verb} it: only message it`);
    return spaceId;
  };
  const stateOf = (spaceId: string) => ({ spaceId, state: spaceAgents.stateOf(spaceId).state });
  /** Calls the app's API as the caller; a refusal becomes the tool's error with the route's message. */
  const call = async (method: "POST" | "DELETE", path: string, body?: unknown) => {
    if (!api) throw new ChainError("not available");
    const res = await callApi(api, mine().id, { method, path, body });
    if (res.status >= 400)
      throw new ChainError((res.body as { error?: string } | undefined)?.error ?? `failed with status ${res.status}`);
    return res;
  };

  tool(
    "sleep_agent",
    "Put the idle agent of a space below yours to sleep, freeing its memory (a message or wake_agent wakes it). Refused while it's working or waiting on an answer.",
    { spaceId: SpaceId },
    async ({ spaceId }) => {
      const id = spaceAgents.mustOf(below(spaceId, "sleep")).id;
      await agents.sleepNow(id);
      return stateOf(spaceId);
    },
    "freely",
  );
  tool(
    "wake_agent",
    "Wake the sleeping agent of a space below yours, or restart a crashed one, without sending it anything. A space with no agent yet gets one from message_agent.",
    { spaceId: SpaceId },
    async ({ spaceId }) => {
      await agents.wake(spaceAgents.mustOf(below(spaceId, "wake")).id);
      return stateOf(spaceId);
    },
    "freely",
  );
  tool(
    "cancel_turn",
    "Cancel the turn the agent of a space below yours is working on.",
    { spaceId: SpaceId },
    async ({ spaceId }) => {
      await spaceAgents.cancel(below(spaceId, "cancel"));
      return stateOf(spaceId);
    },
  );
  if (!api) return;
  tool(
    "create_space",
    "Make a new space with no agent, under your own space or one below it. Message it with message_agent to start its agent, which runs in your permission mode; its preamble shows in the new space's chat right away as context, and goes on top of that first message.",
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
      folder: SpaceFolderChoice.optional().describe("defaults to a new folder"),
      task: TaskHanded,
    },
    async ({ name, parentId, description, preamble, role, folder, task }) => {
      const own = mine().spaceId;
      if (!own) throw new ChainError("you aren't a space's agent");
      const parent = parentId ?? own;
      if (!spaces.subtree(own).has(space(parent).id))
        throw new ChainError(`space ${parent} isn't yours or below yours, so you can't make spaces in it`);
      const request = tracker.handOver(mine().id, task);
      // On the CLI of the agent that makes it, like a worker.
      const settings = { description, preamble, role, folder, agentCli: mine().cli ?? DEFAULT_AGENT_CLI };
      const { body } = await call("POST", "/api/spaces", { name, parentId: parent, settings });
      const made = body as Space;
      // It has no agent yet to be told by a message, and its first message may be the user's.
      const on = task === undefined ? undefined : request(made.id);
      if (on) tracker.resume(made.id, on);
      return { spaceId: made.id, name: made.name, ...(made.settings.folder && { folder: made.settings.folder }) };
    },
  );
  tool(
    "delete_space",
    "Delete a space below yours with everything under it, ending their agents. Use it to close a finished worker. A worktree Meatspace made for it is removed with its branch unless it has uncommitted changes or unmerged commits (the result lists what was kept); other folders' files stay unless `files` is true and Meatspace made the folder.",
    { spaceId: SpaceId, files: z.boolean().optional() },
    async ({ spaceId, files }) => {
      below(spaceId, "delete");
      const spaceCount = spaces.subtree(spaceId).size;
      const { body } = await call("DELETE", `/api/spaces/${spaceId}${files ? "?files=true" : ""}`);
      const kept = (body as SpaceDeleted | undefined)?.kept;
      return { deleted: spaceCount, ...(kept && { kept }) };
    },
  );
}
