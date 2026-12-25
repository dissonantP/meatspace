import { z } from "zod";

/** One of the plan's usage limits: how much of it is used, and when it resets. */
export const UsageLimit = z.object({ percent: z.number(), resetsAt: z.iso.datetime({ offset: true }).optional() });
export type UsageLimit = z.infer<typeof UsageLimit>;

/** The plan's usage limits; a limit that doesn't apply to the plan is left out. */
export const Usage = z.object({ fiveHour: UsageLimit.optional(), weekly: UsageLimit.optional() });
export type Usage = z.infer<typeof Usage>;

/**
 * A space's token usage since the weekly limit last reset: its agents, those of the spaces under it,
 * and their subagents. `weighted` counts tokens by cost (input 1, cache write 1.25, cache read 0.1,
 * output 5), out of `totalWeighted` over every Claude session. `percent` is its share of
 * `weeklyPercent`, the weekly limit's percent used, so both are left out when the plan has no weekly limit.
 * With agents on machines logged in to other plans, `percent` adds up the shares of each, and `since` and
 * `weeklyPercent` are those of the plan the space used most. `unknown` names the machines that haven't said.
 */
export const SpaceUsage = z.object({
  since: z.iso.datetime(),
  weighted: z.number(),
  totalWeighted: z.number(),
  weeklyPercent: z.number().optional(),
  percent: z.number().optional(),
  unknown: z.array(z.string()).optional(),
});
export type SpaceUsage = z.infer<typeof SpaceUsage>;
