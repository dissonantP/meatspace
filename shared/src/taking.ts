import { z } from "zod";
import { SharedTypeId } from "./shared-instructions";

/** What this Meatspace takes from the ones linked to it: /api/taking. */

export const OwnItem = z.object({ id: z.string(), type: SharedTypeId, name: z.string() });
export type OwnItem = z.infer<typeof OwnItem>;

export const TakenItem = OwnItem.extend({
  /**
   * `offered`: there to be taken. `following`: taken, and as its source has it. `waiting`: for the user's review.
   * `yours`: taken and since changed here, so it follows no more. `kept`: its source doesn't offer it any more.
   */
  state: z.enum(["offered", "following", "waiting", "yours", "kept"]),
  waiting: z.enum(["new", "changed", "removed"]).optional(),
  /** Of a new one: something here by that name makes way for it. */
  replaces: z.boolean().optional(),
  /** Why it isn't here as it was taken. */
  problem: z.string().optional(),
  /** The other link it's taken from, where this one only offers it too. */
  from: z.string().optional(),
});
export type TakenItem = z.infer<typeof TakenItem>;

export const Taking = z.object({
  links: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      reachable: z.boolean(),
      /** Why what it offers couldn't be read just now. */
      error: z.string().optional(),
      /** Whether it lends its Claude login. */
      lends: z.boolean(),
      /** Whether this machine is to use it. */
      account: z.boolean(),
      accountError: z.string().optional(),
      items: z.array(TakenItem),
    }),
  ),
  reviewed: z.partialRecord(SharedTypeId, z.boolean()),
  /** This Meatspace's own items, which a link can be given to take. */
  own: z.array(OwnItem),
  /** What the client on this machine still lets another Meatspace set here, which would get in the way. */
  client: z.object({ sharing: z.boolean(), accounts: z.boolean() }).optional(),
});
export type Taking = z.infer<typeof Taking>;

export const TakeItemRequest = z.strictObject({ link: z.string(), ids: z.array(z.string()).min(1) });
export const ApproveTakenRequest = z.strictObject({ id: z.string(), hash: z.string() });
export const TakeAccountRequest = z.strictObject({ link: z.string().nullable() });
