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

/** A session's log files, its subagents' among them. */
type SessionLogs = { id: string; files: string[] };

/** Where one agent CLI keeps what its sessions used, and how to read it. */
type Plan = {
  weekly: () => Promise<Usage>;
  /** Every session with a log that changed since `since`. */
  sessions: (since: string) => Promise<SessionLogs[]>;
  /** A line without this has nothing to count. */
  marker: string;
  /** Adds what the line's response used to `session`, if it's from after the reset and not counted yet. */
  count: (entry: unknown, session: Session, file: string) => void;
};

const WEEK_MS = 7 * 24 * 3600 * 1000;

/**
 * Tokens used since the weekly reset, read from the session logs of the plan the usage bar shows: Claude's
 * (`<projects>/*\/<id>.jsonl` and the session's `subagents/` logs), or Codex's where only that one is ready.
 * A session's weighted total is kept until its logs change, so a repeat read parses only the sessions that
 * changed.
 */
export class SpaceUsage {
  private readonly cache = new Map<string, Session>();

  constructor(
    private readonly projectsDir: string,
    private readonly weekly: () => Promise<Usage>,
    /** The agent sessions in the space and everything under it; throws SpaceNotFoundError. */
    private readonly sessionsOf: (spaceId: string) => string[],
    /** Codex's `sessions` folders and weekly limit, and whether its plan is the one shown. */
    private readonly codex?: { dirs: string[]; weekly: () => Promise<Usage>; shown: () => Promise<boolean> },
  ) {}

  /** The space's share of the weekly allowance: its agents, its descendants' and their subagents. */
  async of(spaceId: string): Promise<SpaceUsageResult> {
    const mine = new Set(this.sessionsOf(spaceId));
    const plan =
      this.codex && (await this.codex.shown())
        ? codexPlan(this.codex.dirs, this.codex.weekly)
        : claudePlan(this.projectsDir, this.weekly);
    const limit = (await plan.weekly()).weekly;
    const since = new Date(limit?.resetsAt ? Date.parse(limit.resetsAt) - WEEK_MS : Date.now() - WEEK_MS).toISOString();
    let total = 0;
    let used = 0;
    for (const logs of await plan.sessions(since)) {
      const weighted = await this.weighted(plan, logs, since);
      total += weighted;
      if (mine.has(logs.id)) used += weighted;
    }
    return {
      since,
      weighted: Math.round(used),
      totalWeighted: Math.round(total),
      ...(limit ? { weeklyPercent: limit.percent, percent: total ? (used / total) * limit.percent : 0 } : {}),
    };
  }

  /** A session's weighted tokens since `since`; logs only grow, so it reads on from where it last stopped. */
  private async weighted(plan: Plan, logs: SessionLogs, since: string): Promise<number> {
    let session = this.cache.get(logs.id);
    if (session?.since !== since) {
      session = { since, weighted: 0, seen: new Set(), offsets: new Map() };
      this.cache.set(logs.id, session);
    }
    for (const f of logs.files) {
      const size = (await stat(f)).size;
      let from = session.offsets.get(f) ?? 0;
      if (size < from) {
        // Rewritten, not grown: start the session over.
        this.cache.delete(logs.id);
        return this.weighted(plan, logs, since);
      }
      if (size > from) from = await sumFrom(plan, f, from, session);
      session.offsets.set(f, from);
    }
    return session.weighted;
  }
}

const changedSince = async (files: string[], since: string) =>
  Math.max(...(await Promise.all(files.map(async (f) => (await stat(f)).mtimeMs)))) >= Date.parse(since);

async function jsonlUnder(dir: string): Promise<string[]> {
  const found = await readdir(dir, { recursive: true }).catch(() => []);
  return found.filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f));
}

/** Regular files only: opening a pipe named like a log would never return. */
async function regularJsonlUnder(dir: string): Promise<string[]> {
  const found = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return found.filter((f) => f.isFile() && f.name.endsWith(".jsonl")).map((f) => join(f.parentPath, f.name));
}

/** Claude's logs: a response's usage is on its message, repeated on several lines, so counted by its id. */
function claudePlan(projectsDir: string, weekly: Plan["weekly"]): Plan {
  return {
    weekly,
    sessions: async (since) => {
      // A session moved to another folder has a log in both (see agents/transcripts.ts).
      const sessions = new Map<string, string[]>();
      for (const dir of await readdir(projectsDir).catch(() => [])) {
        for (const f of await readdir(join(projectsDir, dir)).catch(() => [])) {
          if (!f.endsWith(".jsonl")) continue;
          const id = basename(f, ".jsonl");
          const files = [join(projectsDir, dir, f), ...(await jsonlUnder(join(projectsDir, dir, id, "subagents")))];
          if (await changedSince(files, since)) sessions.set(id, [...(sessions.get(id) ?? []), ...files]);
        }
      }
      return [...sessions].map(([id, files]) => ({ id, files }));
    },
    marker: '"usage"',
    count: (entry, session) => {
      const { timestamp, message } = entry as {
        timestamp?: string;
        message?: { id?: string; usage?: Record<string, number | undefined> };
      };
      if (!message?.usage || (timestamp ?? "") < session.since) return;
      if (message.id) {
        if (session.seen.has(message.id)) return;
        session.seen.add(message.id);
      }
      for (const [field, weight] of Object.entries(WEIGHTS)) session.weighted += (message.usage[field] ?? 0) * weight;
    },
  };
}

type CodexTokens = Record<
  "input_tokens" | "cached_input_tokens" | "cache_write_input_tokens" | "output_tokens",
  number | undefined
>;

/**
 * Codex's logs (`<sessions>/<year>/<month>/<day>/rollout-*.jsonl`): one per thread, a subagent's naming its
 * session in its first line. A `token_count` is repeated until the thread's total grows.
 */
function codexPlan(dirs: string[], weekly: Plan["weekly"]): Plan {
  return {
    weekly,
    sessions: async (since) => {
      const sessions = new Map<string, string[]>();
      for (const file of (await Promise.all(dirs.map(regularJsonlUnder))).flat()) {
        // One that went away or can't be read is left out, not the end of everyone's figures.
        if (!(await changedSince([file], since).catch(() => false))) continue;
        const id = await codexSession(file);
        if (id) sessions.set(id, [...(sessions.get(id) ?? []), file]);
      }
      return [...sessions].map(([id, files]) => ({ id, files }));
    },
    marker: '"token_count"',
    count: (entry, session, file) => {
      const { timestamp, payload } = entry as {
        timestamp?: string;
        payload?: { type?: string; info?: { total_token_usage?: object; last_token_usage?: CodexTokens } | null };
      };
      const last = payload?.type === "token_count" ? payload.info?.last_token_usage : undefined;
      if (!last || (timestamp ?? "") < session.since) return;
      const key = `${file} ${JSON.stringify(payload?.info?.total_token_usage)}`;
      if (session.seen.has(key)) return;
      session.seen.add(key);
      const cached = last.cached_input_tokens ?? 0;
      const written = last.cache_write_input_tokens ?? 0;
      // Codex's input includes what was read from and written to the cache.
      session.weighted +=
        ((last.input_tokens ?? 0) - cached - written) * WEIGHTS.input_tokens +
        written * WEIGHTS.cache_creation_input_tokens +
        cached * WEIGHTS.cache_read_input_tokens +
        (last.output_tokens ?? 0) * WEIGHTS.output_tokens;
    },
  };
}

/** The session a Codex thread's log belongs to, from its `session_meta` line. */
async function codexSession(file: string): Promise<string | undefined> {
  const input = createReadStream(file, { encoding: "utf8" });
  try {
    for await (const line of createInterface({ input })) {
      const { payload } = JSON.parse(line) as { payload?: { session_id?: string; id?: string } };
      return payload?.session_id ?? payload?.id;
    }
  } catch {
    return undefined;
  } finally {
    input.destroy();
  }
  return undefined;
}

/**
 * Counts the log's lines from byte `from` on into `session`. Returns where it got to, short of a last line
 * that's still being written.
 */
async function sumFrom(plan: Plan, path: string, from: number, session: Session): Promise<number> {
  let at = from;
  for await (const line of createInterface({ input: createReadStream(path, { encoding: "utf8", start: from }) })) {
    const next = at + Buffer.byteLength(line) + 1;
    if (!line.includes(plan.marker)) {
      at = next;
      continue;
    }
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      break;
    }
    at = next;
    plan.count(entry, session, path);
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
