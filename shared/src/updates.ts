import { z } from "zod";

/** Meatspace updating itself (/api/updates): the user's only. */

/** One commit of Meatspace: its short hash and when it was made. */
export const Version = z.object({ commit: z.string(), date: z.string() });
export type Version = z.infer<typeof Version>;

/** How the last update went, as `deploy/update.ts` writes it in `<config>/update/status.json`. */
export const UpdateRun = z.object({
  state: z.enum(["running", "done", "failed"]),
  /** What it's doing, or was doing when it failed, as a sentence. */
  step: z.string(),
  startedAt: z.string(),
  /** The commit it started from. */
  from: z.string().optional(),
  /** Why it failed, in a sentence or two. */
  error: z.string().optional(),
  /** What the command that failed said last. */
  output: z.string().optional(),
});
export type UpdateRun = z.infer<typeof UpdateRun>;

export const UpdateInfo = z.object({
  /** What's running; left out where Meatspace isn't a git checkout. */
  running: Version.optional(),
  /**
   * `button`: it can update itself. `by-hand`: nothing here can restart it, so the commands are shown. `developed`:
   * it's deployed with deploy.sh, as where Meatspace is developed. `none`: not a git checkout.
   */
  kind: z.enum(["button", "by-hand", "developed", "none"]),
  /** Whether it looks for a newer version by itself. */
  check: z.boolean(),
  checkedAt: z.string().optional(),
  newer: Version.optional(),
  /** Why the last look failed, or why it can't be updated as it is. */
  problem: z.string().optional(),
  /** What git said when the last look failed. */
  said: z.string().optional(),
  run: UpdateRun.optional(),
});
export type UpdateInfo = z.infer<typeof UpdateInfo>;

/** What the restart of an update would interrupt, by name and what it's doing. */
export const UpdatePreview = z.object({ interrupted: z.array(z.string()) });
export type UpdatePreview = z.infer<typeof UpdatePreview>;

export const UpdateSettings = z.strictObject({ check: z.boolean() });
