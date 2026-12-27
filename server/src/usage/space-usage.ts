import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import {
  type AgentSession,
  SpaceId,
  type SpaceUsage as SpaceUsageResult,
  type Usage,
  UsageLimit,
} from "@meatspace/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { hostOf, isMeatspaceHost, meatspaceHost } from "../agents/off-machine";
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
type PlanLogs = {
  weekly: () => Promise<Usage>;
  /** Every session with a log that changed since `since`. */
  sessions: (since: string) => Promise<SessionLogs[]>;
  /** A line without this has nothing to count. */
  marker: string;
  /** Adds what the line's response used to `session`, if it's from after the reset and not counted yet. */
  count: (entry: unknown, session: Session, file: string) => void;
};

const WEEK_MS = 7 * 24 * 3600 * 1000;

/** Far more than anyone uses, and small enough to add up. */
const Tokens = z.number().min(0).max(1e15);

/** What sessions on one machine used of its plan since the plan's weekly reset, weighted. */
export const TokensUsed = z.object({
  since: z.iso.datetime(),
  /** Each of the sessions asked about that used any. */
  sessions: z.record(z.string(), Tokens),
  /** Every session there, asked about or not. */
  total: Tokens,
  weekly: UsageLimit.extend({ percent: z.number().min(0).max(1000) }).optional(),
});
export type TokensUsed = z.infer<typeof TokensUsed>;

/**
 * Tokens used since the weekly reset, read from the session logs of the plan the usage bar shows: Claude's
 * (`<projects>/*\/<id>.jsonl` and the session's `subagents/` logs), or Codex's where only that one is ready.
 * A session's weighted total is kept until its logs change, so a repeat read parses only the sessions that
 * changed.
 */
export class TokenUsage {
  private readonly cache = new Map<string, Session>();

  constructor(
    private readonly projectsDir: string,
    private readonly weekly: () => Promise<Usage>,
    /** Codex's `sessions` folders and weekly limit, and whether its plan is the one shown. */
    private readonly codex?: { dirs: string[]; weekly: () => Promise<Usage>; shown: () => Promise<boolean> },
    /** When Claude's account last changed: what was used before went on another plan. */
    private readonly accountSince: () => number | undefined = () => undefined,
  ) {}

  /** What each of the sessions `ids` used, with its subagents. */
  async of(ids: readonly string[]): Promise<TokensUsed> {
    const asked = new Set(ids);
    const codex = this.codex && (await this.codex.shown()) ? this.codex : undefined;
    const plan = codex ? codexPlan(codex.dirs, codex.weekly) : claudePlan(this.projectsDir, this.weekly);
    const limit = (await plan.weekly()).weekly;
    const week = limit?.resetsAt ? Date.parse(limit.resetsAt) - WEEK_MS : Date.now() - WEEK_MS;
    const since = new Date(Math.max(week, (codex ? undefined : this.accountSince()) ?? 0)).toISOString();
    let total = 0;
    const sessions: Record<string, number> = {};
    for (const logs of await plan.sessions(since)) {
      const weighted = await this.weighted(plan, logs, since);
      total += weighted;
      if (weighted && asked.has(logs.id)) sessions[logs.id] = weighted;
    }
    return { since, sessions, total, ...(limit && { weekly: limit }) };
  }

  /** A session's weighted tokens since `since`; logs only grow, so it reads on from where it last stopped. */
  private async weighted(plan: PlanLogs, logs: SessionLogs, since: string): Promise<number> {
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

/**
 * What sessions on other machines used, as each machine last said: a space's figures are read from what's held here,
 * also while a machine is away, and reading them sends it nothing.
 */
export class UsageElsewhere {
  private readonly held = new Map<string, TokensUsed>();
  private readonly asking = new Set<string>();
  /** Why each machine last said nothing, so the log has it once. */
  private readonly failed = new Map<string, string>();

  constructor(
    private readonly sessions: () => Pick<AgentSession, "id" | "host" | "state">[],
    private readonly ask: (host: string, ids: string[]) => Promise<TokensUsed>,
  ) {}

  /** Asks each machine whose figures may have changed: one with an agent awake, or that hasn't said yet. */
  async look(): Promise<void> {
    const hosts = new Map<string, { ids: string[]; awake: boolean }>();
    for (const session of this.sessions()) {
      const { id, state } = session;
      const host = hostOf(session);
      if (isMeatspaceHost(host)) continue;
      const there = hosts.get(host) ?? { ids: [], awake: false };
      there.ids.push(id);
      there.awake ||= state === "idle" || state === "running";
      hosts.set(host, there);
    }
    await Promise.all(
      [...hosts].map(async ([host, { ids, awake }]) => {
        if (this.asking.has(host) || (!awake && this.all().has(host))) return;
        this.asking.add(host);
        try {
          this.held.set(host, await this.ask(host, ids));
          this.failed.delete(host);
        } catch (e) {
          // One that's away, or has no client, keeps what it last said.
          const { message } = e as Error;
          if (this.failed.get(host) !== message) console.error(`usage on ${host}: ${message}`);
          this.failed.set(host, message);
        } finally {
          this.asking.delete(host);
        }
      }),
    );
  }

  /** What each machine last said, unless its week is over. */
  all(): Map<string, TokensUsed> {
    // With no weekly limit, `since` is a week before it was said.
    const over = ({ since, weekly }: TokensUsed) =>
      weekly?.resetsAt ? Date.parse(weekly.resetsAt) <= Date.now() : Date.parse(since) + 2 * WEEK_MS <= Date.now();
    return new Map([...this.held].filter(([, used]) => !over(used)));
  }
}

/** Each space's share of the weekly allowance: its agents, its descendants' and their subagents, on every machine. */
export class SpaceUsage {
  constructor(
    /** The agent sessions in the space and everything under it; throws SpaceNotFoundError. */
    private readonly sessionsOf: (spaceId: string) => Pick<AgentSession, "id" | "host">[],
    private readonly here: Pick<TokenUsage, "of">,
    private readonly elsewhere?: Pick<UsageElsewhere, "all">,
  ) {}

  async of(spaceId: string): Promise<SpaceUsageResult> {
    const sessions = this.sessionsOf(spaceId);
    const idsOn = (host: string) => sessions.filter((s) => hostOf(s) === host).map((s) => s.id);
    const here = idsOn(meatspaceHost());
    const used = [usedBy(here, await this.here.of(here))];
    const elsewhere = this.elsewhere?.all() ?? new Map<string, TokensUsed>();
    const unknown: string[] = [];
    // Only the space's own machines, though others may use the same plan: a hacked one would skew every space's share.
    for (const host of new Set(sessions.map((s) => hostOf(s)))) {
      if (isMeatspaceHost(host)) continue;
      const there = elsewhere.get(host);
      if (there) used.push(usedBy(idsOn(host), there));
      else unknown.push(host);
    }
    const plans = plansOf(used);
    // The space's own plan is the one it used most.
    const main = plans.reduce((a, b) => (b.weighted > a.weighted ? b : a));
    const counted = plans.filter((p) => p === main || p.weighted);
    const sum = (of: (p: Plan) => number) => counted.reduce((total, p) => total + of(p), 0);
    const share = ({ weighted, total, weekly }: Plan) => (weekly && total ? (weighted / total) * weekly.percent : 0);
    return {
      since: main.since,
      weighted: Math.round(sum((p) => p.weighted)),
      totalWeighted: Math.round(sum((p) => p.total)),
      ...(main.weekly && { weeklyPercent: main.weekly.percent, percent: sum(share) }),
      ...(unknown.length && { unknown }),
    };
  }
}

type Plan = Pick<TokensUsed, "since" | "total" | "weekly"> & { weighted: number };

/** What the sessions `ids` used of a machine's plan. */
const usedBy = (ids: string[], { sessions, ...plan }: TokensUsed): Plan => ({
  ...plan,
  weighted: ids.reduce((sum, id) => sum + (sessions[id] ?? 0), 0),
});

/** The machines' plans, those of one login added up: that's when their weeks end in the same minute. */
function plansOf(machines: Plan[]): Plan[] {
  const plans = new Map<string, Plan>();
  for (const [i, plan] of machines.entries()) {
    const resetsAt = plan.weekly?.resetsAt;
    const key = resetsAt ? String(Math.round(Date.parse(resetsAt) / 60_000)) : `machine ${i}`;
    const same = plans.get(key);
    if (same) Object.assign(same, { weighted: same.weighted + plan.weighted, total: same.total + plan.total });
    else plans.set(key, { ...plan });
  }
  return [...plans.values()];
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
function claudePlan(projectsDir: string, weekly: PlanLogs["weekly"]): PlanLogs {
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

/** Where Codex keeps its sessions: Meatspace's, in `home`, and the user's own, which count against the same plan. */
export const codexSessionDirs = (home: string) =>
  [home, process.env.CODEX_HOME || join(homedir(), ".codex")].map((dir) => join(dir, "sessions"));

type CodexTokens = Record<
  "input_tokens" | "cached_input_tokens" | "cache_write_input_tokens" | "output_tokens",
  number | undefined
>;

/**
 * Codex's logs (`<sessions>/<year>/<month>/<day>/rollout-*.jsonl`): one per thread, a subagent's naming its
 * session in its first line. A `token_count` is repeated until the thread's total grows.
 */
function codexPlan(dirs: string[], weekly: PlanLogs["weekly"]): PlanLogs {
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
async function sumFrom(plan: PlanLogs, path: string, from: number, session: Session): Promise<number> {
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
