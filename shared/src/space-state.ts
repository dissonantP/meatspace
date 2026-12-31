import { z } from "zod";
import { AgentCrash, HostId, WaitingRequest } from "./agents";
import { Space } from "./spaces";

/**
 * A space's state, derived from its agent on the server. working: a turn runs, or a message to it
 * is being taken (starting or waking the agent); blocked: a permission request or question waits on
 * you, or a login (its agent CLI's expired); crashed: its agent process died, and it waits for a restart; restarting: it's being
 * restarted; idle: anything else, including no agent yet and an agent asleep.
 */
export const SpaceState = z.enum(["working", "idle", "blocked", "crashed", "restarting"]);
export type SpaceState = z.infer<typeof SpaceState>;

/**
 * A space's state, with the crash while it's crashed; its agent's session id once it has one (its
 * chat exists; a new conversation changes it);
 * whether it has new updates: a turn that
 * came from you (your prompt, or a scheduled task shown in What's new) ended since you last opened
 * it; while it's blocked, the request it waits on, so it can be answered away from its chat; and its host while that's offline: its agent couldn't be started there the last time it was
 * tried (the server tries spaces' hosts at startup and on its periodic check), and its agents
 * are unreachable until the host is back.
 */
export const SpaceStatus = z.object({
  state: SpaceState,
  crash: AgentCrash.optional(),
  agentId: z.string().optional(),
  newUpdates: z.boolean(),
  waiting: WaitingRequest.optional(),
  /** Since when it has waited on that request. */
  waitingSince: z.iso.datetime().optional(),
  /** Blocked because its agent CLI's login expired; a login lets it go on. */
  loginRequired: z.boolean().optional(),
  offlineHost: HostId.optional(),
  /** Its host while that's a machine let go so that it can sleep, which isn't being offline. */
  asleepHost: HostId.optional(),
  /** While idle: how many background tasks (a Monitor, a command run in the background) the agent waits on. */
  backgroundTasks: z.number().int().optional(),
  /** While idle: how many of those are subagents; the UI shows the space as working while any runs. */
  backgroundSubagents: z.number().int().optional(),
});
export type SpaceStatus = z.infer<typeof SpaceStatus>;

/**
 * A space as the API returns it: as stored, with its state, and its description as written
 * automatically, if one has been (`settings.description`, when set, overrides it).
 */
export const SpaceWithState = Space.extend(SpaceStatus.shape).extend({ autoDescription: z.string().optional() });
export type SpaceWithState = z.infer<typeof SpaceWithState>;

/** The tree as the API returns it: each space with its state. */
/** `nameOnly`: over a link, a root it doesn't show, there only to hold the spaces it does. */
export type SpaceTree = Omit<SpaceWithState, "parentId"> & {
  nameOnly?: true | undefined;
  root?: true | undefined;
  children: SpaceTree[];
};
export const SpaceTree: z.ZodType<SpaceTree> = z.lazy(() =>
  SpaceWithState.omit({ parentId: true }).extend({
    nameOnly: z.literal(true).optional(),
    /** At the root of its machine: listed with Home's children, but not under it (see SpaceNode). */
    root: z.literal(true).optional(),
    children: z.array(SpaceTree),
  }),
);

/** Why a space is in What's new: it's blocked, its agent crashed, or it has new updates. */
export const WhatsNewReason = z.enum(["blocked", "crashed", "new_updates"]);
export type WhatsNewReason = z.infer<typeof WhatsNewReason>;

/** Why the space is in What's new, if it is. */
export const whatsNewReason = ({ state, newUpdates }: Pick<SpaceStatus, "state" | "newUpdates">) =>
  state === "blocked" || state === "crashed" ? state : newUpdates ? ("new_updates" as const) : undefined;

/** A space in What's new, with why it's listed and its path (the names from Home's child down). */
export const WhatsNewEntry = SpaceWithState.extend({ reason: WhatsNewReason, path: z.array(z.string()) });
export type WhatsNewEntry = z.infer<typeof WhatsNewEntry>;
export const WhatsNewList = z.array(WhatsNewEntry);
