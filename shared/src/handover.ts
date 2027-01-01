import { z } from "zod";
import { SpaceId } from "./spaces";

/**
 * Handing spaces to a linked Meatspace. The user of the one giving them names the spaces for one link (a grant, used
 * once and for an hour); the user of the other takes them. The giving side holds them still from the pull, and writing
 * that it committed is what moves them: until then they're its own, and after that they're the other's.
 */

/** Which spaces go with the one picked: those under it, or every one on its machine. */
export const HandoverScope = z.enum(["below", "machine"]);
export type HandoverScope = z.infer<typeof HandoverScope>;

export const HandoverState = z.enum(["offered", "frozen", "committed", "done"]);
export type HandoverState = z.infer<typeof HandoverState>;

export const HandoverName = z.object({ id: SpaceId, name: z.string() });
export type HandoverName = z.infer<typeof HandoverName>;

export const HandoverGrant = z.object({
  id: z.string(),
  link: z.string(),
  /** The link's name, as it was. */
  to: z.string(),
  spaces: z.array(HandoverName),
  state: HandoverState,
  expiresAt: z.iso.datetime(),
  /** The space of each terminal open in them now, which keeps them from being taken. */
  terminals: z.array(HandoverName).optional(),
});
export type HandoverGrant = z.infer<typeof HandoverGrant>;

export const HandoverPick = z.object({ space: SpaceId, scope: HandoverScope });
export type HandoverPick = z.infer<typeof HandoverPick>;

export const HandoverGrantRequest = HandoverPick.extend({
  link: z.string().min(1),
  /** End the terminals open in the spaces, as an open one keeps them from being taken. */
  closeTerminals: z.boolean().optional(),
});
export type HandoverGrantRequest = z.infer<typeof HandoverGrantRequest>;

/** What the pick would hand over, and why it can't be, if it can't. */
export const HandoverPicked = z.object({
  spaces: z.array(HandoverName),
  /** The machine they're on, unless that's this one. */
  machine: z.string().optional(),
  problems: z.array(z.string()),
  /** The space of each terminal open in them. */
  terminals: z.array(HandoverName),
});
export type HandoverPicked = z.infer<typeof HandoverPicked>;

/** A space being taken here, and how far that has got. */
export const HandoverTaking = z.object({
  link: z.string(),
  spaces: z.array(HandoverName),
  /** `waiting`: it hasn't got through; it goes on by itself. */
  state: z.enum(["waiting", "done"]),
  error: z.string().optional(),
  /** Whether it can be given up: this one doesn't know that the other side has handed them over. */
  givable: z.boolean().optional(),
  /** What came out differently from what was shown, as it changed here meanwhile. */
  notes: z.array(z.string()).optional(),
});
export type HandoverTaking = z.infer<typeof HandoverTaking>;

export const HandoverStatus = z.object({
  grants: z.array(HandoverGrant),
  taking: HandoverTaking.optional(),
});
export type HandoverStatus = z.infer<typeof HandoverStatus>;

/** What the one taking is shown before it confirms. With a blocker it can't. */
export const HandoverPreflight = z.object({
  /** Nothing is offered over the link without it. */
  offer: z
    .object({
      grant: z.string(),
      /** `parent`: the one it's under, if that's handed too. */
      spaces: z.array(HandoverName.extend({ parent: SpaceId.optional() })),
      blockers: z.array(z.string()),
      /** What will be different here, and what's cut. */
      notes: z.array(z.string()),
      /** What runs here on the other side's word once taken: role prompts, tool lists, preambles, commands. */
      runs: z.array(z.object({ space: z.string(), what: z.string(), text: z.string() })),
      /** Stands for what was shown; taking it sends it back, and anything else is refused. */
      seen: z.string(),
    })
    .optional(),
});
export type HandoverPreflight = z.infer<typeof HandoverPreflight>;

/** The offer over a link, without what's in it. */
export const HandoverOffered = z.object({ grant: z.string().optional() });

export const HandoverTake = z.object({
  link: z.string().min(1),
  grant: z.string().min(1),
  /** The preflight's `seen`: what the user looked at. */
  seen: z.string().min(1),
  /** The space here they go under. */
  under: SpaceId,
  /** Also show them to the Meatspace they come from, at the level the link has. */
  show: z.boolean().optional(),
});
export type HandoverTake = z.infer<typeof HandoverTake>;
