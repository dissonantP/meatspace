import { HandoverName, MachineLevel, SpaceId } from "@meatspace/shared";
import { z } from "zod";

/** Counts up whenever a store's part gains something one before this can't keep: an older one refuses it whole. */
export const BUNDLE_VERSION = 4;

export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The most a bundle may be, chat logs and all. */
export const MOST_BUNDLE = 256 * 1024 * 1024;

/** What goes over the link: each store's part, and what only the giving side knows. */
export const Bundle = z.object({
  version: z.number().int(),
  /** The giving machine's time zone, which its schedules' times were by. */
  zone: z.string().max(100).optional(),
  /** The machine the spaces are on, which is the one taking them, if its agents may do all on the giving side. */
  machine: z.string().max(100).optional(),
  grant: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
  spaces: z.array(HandoverName),
  parts: z.record(z.string(), z.unknown()),
  /** What's cut or different, in words. */
  cuts: z.array(z.string()),
  /** Why it can't be handed over just now. */
  blockers: z.array(z.string()),
  lower: z.array(z.object({ space: SpaceId, level: MachineLevel })),
});
export type Bundle = z.infer<typeof Bundle>;

/** What the other end of a link asks about a hand-over. */
export const HandoverAsk = z.object({
  verb: z.enum(["offer", "check", "pull", "commit", "abort", "state", "done"]),
  id: z.string().max(64).optional(),
});
export type HandoverAsk = z.infer<typeof HandoverAsk>;

export const Offered = z.object({ grant: z.string().max(64).optional() });
export const Stands = z.object({ state: z.enum(["offered", "frozen", "committed", "done", "gone"]) });
