import { Hono } from "hono";
import { z } from "zod";
import { withQuery } from "../http";
import type { ActivityLog } from "./log";

/** The most events a page returns, and the default. */
const PAGE_LIMIT = 500;

const Limit = z.coerce.number().int().min(1).max(PAGE_LIMIT).default(PAGE_LIMIT);
const Query = z.object({
  after: z.coerce.number().int().min(0).default(0),
  /** Only events before this position: with `latest`, the page before one you have (scrolling back). */
  before: z.coerce.number().int().min(1).optional(),
  limit: Limit,
  /** `true` for the last `limit` events after `after` rather than the first: a view opening on now. */
  latest: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});
/** The merged feed can be cut to one space and everything in it. */
const FeedQuery = Query.extend({ space: z.string().min(1).optional() });

/**
 * The activity log under /api/activity. Both return an ActivityPage; pass its `next` as `after`.
 * `spaceLogs` names the logs of a space and everything in it (its agents').
 */
export const activityRoutes = (log: ActivityLog, spaceLogs: (spaceId: string) => Set<string> = () => new Set()) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof z.ZodError) return c.json({ error: "invalid query" }, 400);
      throw e;
    })
    // Every session's events (or those in `space`) after a log position, in the order they were written.
    .get("/", withQuery(FeedQuery), (c) => {
      const { after, limit, latest, space, before } = c.var.query;
      return c.json(log.feed(after, limit, latest, space === undefined ? undefined : spaceLogs(space), before));
    })
    // One session's events after a sequence number.
    .get("/sessions/:id", withQuery(Query), (c) => {
      const id = c.req.param("id");
      if (!log.has(id)) return c.json({ error: `no activity for session ${id}` }, 404);
      const { after, limit, latest, before } = c.var.query;
      return c.json(log.read(id, after, limit, latest, before));
    });
