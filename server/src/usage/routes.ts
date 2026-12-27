import type { Usage } from "@meatspace/shared";
import { Hono } from "hono";

/** `read`, reusing a result for `maxAgeMs` (each read starts a CLI process); a failed read isn't kept. */
export function cachedUsage(read: () => Promise<Usage>, maxAgeMs = 60_000) {
  let last: { at: number; usage: Promise<Usage> } | undefined;
  const cached = (): Promise<Usage> => {
    if (!last || Date.now() - last.at > maxAgeMs) {
      const usage = read();
      last = { at: Date.now(), usage };
      usage.catch(() => {
        if (last?.usage === usage) last = undefined;
      });
    }
    return last.usage;
  };
  /** The next call reads afresh, e.g. after the plan read from changed. */
  return Object.assign(cached, {
    clear: () => {
      last = undefined;
    },
  });
}

/** GET /api/usage: the plan's usage limits; a failed read is a 502 with why. */
export function usageRoutes(read: () => Promise<Usage>) {
  return new Hono().get("/", async (c) => {
    try {
      return c.json(await read());
    } catch (e) {
      return c.json({ error: (e as Error).message }, 502);
    }
  });
}
