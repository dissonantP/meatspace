import { Cron } from "croner";
import { z } from "zod";

/** A cron expression (five fields, or six with seconds first), in the server's time zone. */
export const CronSchedule = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .superRefine((s, ctx) => {
    try {
      new Cron(s, { paused: true });
    } catch (e) {
      ctx.addIssue({ code: "custom", message: `bad schedule: ${(e as Error).message}` });
    }
  });
