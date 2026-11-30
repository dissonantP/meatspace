import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { SpaceId, type SpaceUsage as SpaceUsageResult, type Usage } from "@meatspace/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { idParam } from "../http";
import { SpaceNotFoundError } from "../spaces/store";

/** What a response's tokens count for, relative to each other (as AutoDev's budget weighs them). */
const WEIGHTS = { input_tokens: 1, cache_creation_input_tokens: 1.25, cache_read_input_tokens: 0.1, output_tokens: 5 };
/** What's been counted of a session: its logs read up to `offsets`. */
interface Session {
  since: string;
  weighted: number;
  seen: Set<string>;
  offsets: Map<string, number>;
}

const WEEK_MS = 7 * 24 * 3600 * 1000;

/**
 * Tokens used since the weekly reset, read from Claude's session logs (`<projects>/*\/<id>.jsonl`
 * and the session's `subagents/` logs). A session's weighted total is kept until its logs change,
 * so a repeat read parses only the sessions that changed.
 */
export class SpaceUsage {
  private readonly cache = new Map<string, Session>();

  constructor(
    private readonly projectsDir: string,
    private readonly weekly: () => Promise<Usage>,
    /** The agent sessions in the space and everything under it; throws SpaceNotFoundError. */
    private readonly sessionsOf: (spaceId: string) => string[],
  ) {}

  /** The space's share of the weekly allowance: its agents, its descendants' and their subagents. */
  async of(spaceId: string): Promise<SpaceUsageResult> {
    const mine = new Set(this.sessionsOf(spaceId));
    const limit = (await this.weekly()).weekly;
    const since = new Date(limit?.resetsAt ? Date.parse(limit.resetsAt) - WEEK_MS : Date.now() - WEEK_MS).toISOString();
    let total = 0;
    let used = 0;
    for (const log of await this.logs(since)) {
      const weighted = await this.weighted(log, since);
      total += weighted;
      if (mine.has(basename(log, ".jsonl"))) used += weighted;
    }
    return {
      since,
      weighted: Math.round(used),
      totalWeighted: Math.round(total),
      ...(limit ? { weeklyPercent: limit.percent, percent: total ? (used / total) * limit.percent : 0 } : {}),
    };
  }

  /** Every session's main log that (or whose subagents) changed since `since`. */
  private async logs(since: string): Promise<string[]> {
    const out: string[] = [];
    const cutoff = Date.parse(since);
    for (const dir of await readdir(this.projectsDir).catch(() => [])) {
      for (const f of await readdir(join(this.projectsDir, dir)).catch(() => [])) {
        if (!f.endsWith(".jsonl")) continue;
        const log = join(this.projectsDir, dir, f);
        if ((await newest(log)) >= cutoff) out.push(log);
      }
    }
    return out;
  }

  /** A session's weighted tokens since `since`; logs only grow, so it reads on from where it last stopped. */
  private async weighted(log: string, since: string): Promise<number> {
    let session = this.cache.get(log);
    if (session?.since !== since) {
      session = { since, weighted: 0, seen: new Set(), offsets: new Map() };
      this.cache.set(log, session);
    }
    for (const f of [log, ...(await subagentLogs(log))]) {
      const size = (await stat(f)).size;
      let from = session.offsets.get(f) ?? 0;
      if (size < from) {
        // Rewritten, not grown: start the session over.
        this.cache.delete(log);
        return this.weighted(log, since);
      }
      if (size > from) from = await sumFrom(f, from, session);
      session.offsets.set(f, from);
    }
    return session.weighted;
  }
}

/** The latest modification time among a session's logs. */
async function newest(log: string): Promise<number> {
  const files = [log, ...(await subagentLogs(log))];
  return Math.max(...(await Promise.all(files.map(async (f) => (await stat(f)).mtimeMs))));
}

async function subagentLogs(log: string): Promise<string[]> {
  const dir = join(log.slice(0, -".jsonl".length), "subagents");
  const found = await readdir(dir, { recursive: true }).catch(() => []);
  return found.filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f));
}

/**
 * Adds the weighted tokens of the log's responses from byte `from` on to `session`, each response
 * (by id, across the session's logs) once: logs repeat a response's usage on several lines.
 * Returns where it got to, short of a last line that's still being written.
 */
async function sumFrom(path: string, from: number, session: Session): Promise<number> {
  let at = from;
  for await (const line of createInterface({ input: createReadStream(path, { encoding: "utf8", start: from }) })) {
    const next = at + Buffer.byteLength(line) + 1;
    if (!line.includes('"usage"')) {
      at = next;
      continue;
    }
    let entry: { timestamp?: string; message?: { id?: string; usage?: Record<string, number | undefined> } };
    try {
      entry = JSON.parse(line);
    } catch {
      break;
    }
    at = next;
    const m = entry.message;
    if (!m?.usage || (entry.timestamp ?? "") < session.since) continue;
    if (m.id) {
      if (session.seen.has(m.id)) continue;
      session.seen.add(m.id);
    }
    for (const [field, weight] of Object.entries(WEIGHTS)) session.weighted += (m.usage[field] ?? 0) * weight;
  }
  return at;
}

/** GET /api/spaces/:id/usage: the space's token usage since the weekly reset. */
export const spaceUsageRoutes = (usage: SpaceUsage) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof SpaceNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
      return c.json({ error: (e as Error).message }, 502);
    })
    .get("/:id/usage", async (c) => c.json(await usage.of(idParam(c, SpaceId, "space"))));
