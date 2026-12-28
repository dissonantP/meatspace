import type { ActivityPage } from "@meatspace/shared";
import { type Context, Hono } from "hono";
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
 * `spaceLogs` names the logs of a space and everything in it (its agents'), `isHeard` whether agents may read a
 * session's (see MachineLevels).
 */
export const activityRoutes = (
  log: ActivityLog,
  spaceLogs: (spaceId: string) => Set<string> = () => new Set(),
  isHeard: (sessionId: string) => boolean = () => true,
  isHeardFrom: (host: string) => boolean = () => true,
) => {
  /** Whether the caller may read a session's log: the user any, an agent those of agents that are heard. */
  const mayRead = (c: Context) => (limited(c) ? isHeard : () => true);
  /** Whether it's an agent that reads others' work: one with only its own space reads only its own schedules' runs. */
  const limited = (c: Context) => !!c.get("agentSession") && !c.get("ownOnly");
  /** A page as the caller is given it: an agent, without what a scheduled run's agent or machine said if it isn't heard. */
  const told = (c: Context, page: ActivityPage): ActivityPage => ({
    ...page,
    events: page.events.map((e) =>
      e.type === "task_run_ended" &&
      ((e.prompted && !mayRead(c)(e.prompted)) || (e.fromHost && limited(c) && !isHeardFrom(e.fromHost)))
        ? { ...e, output: undefined, error: e.error && "no details" }
        : e,
    ),
  });
  return (
    new Hono()
      .onError((e, c) => {
        if (e instanceof z.ZodError) return c.json({ error: "invalid query" }, 400);
        throw e;
      })
      // Every session's events (or those in `space`) after a log position, in the order they were written.
      .get("/", withQuery(FeedQuery), (c) => {
        const { after, limit, latest, space, before } = c.var.query;
        const ids = space === undefined ? log.sessions() : [...spaceLogs(space)];
        return c.json(told(c, log.feed(after, limit, latest, new Set(ids.filter(mayRead(c))), before)));
      })
      // One session's events after a sequence number.
      .get("/sessions/:id", withQuery(Query), (c) => {
        const id = c.req.param("id");
        if (!log.has(id)) return c.json({ error: `no activity for session ${id}` }, 404);
        if (!mayRead(c)(id))
          return c.json({ error: "the user's setting for that session's machine keeps it from other agents" }, 403);
        const { after, limit, latest, before } = c.var.query;
        return c.json(told(c, log.read(id, after, limit, latest, before)));
      })
  );
};
