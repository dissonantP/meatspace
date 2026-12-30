import { type AgentCliId, DEFAULT_HOST, type Usage } from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { withBody } from "../http";
import { editSettings, loadSettings } from "../settings";
import { HostError } from "./host-exec";
import { resumeTurns } from "./resume";

export const LIMIT_RESUME_PROMPT =
  "[Meatspace, not the user] Your turn was cut off by the usage limit, which has reset. Continue where you left off; if you had already finished, just say so briefly.";

/** How long a session cut off again soon after a resume waits, when nothing says when the limit resets. */
const RETRY_MS = 3600_000;

/** What Claude Code says when the plan's limit is hit, e.g. "You've hit your 5-hour limit · resets 6pm (…)". */
export const isLimitMessage = (text: string) => /You've hit your [\w -]*limit/.test(text);

/** A failed prompt's error, if it's the usage limit: the adapter sends ACP's quota error, with the reset if it knows. */
export function limitError(e: Error): { resetsAt?: string } | undefined {
  const { code, data } = e as { code?: number; data?: { resetsAt?: string } };
  if (code !== -32003 && !isLimitMessage(e.message)) return undefined;
  return { resetsAt: data?.resetsAt };
}

/** When a session just cut off may be resumed at the earliest; undefined: as soon as the usage allows. */
export function notBeforeFor(resetsAt: string | undefined, resumedAt: string | undefined, now: number) {
  if (resetsAt && Date.parse(resetsAt) > now) return resetsAt;
  // Resumed and straight into a limit the usage doesn't show: wait rather than go round.
  if (resumedAt && now - Date.parse(resumedAt) < RETRY_MS) return new Date(now + RETRY_MS).toISOString();
  return undefined;
}

/** While a limit is used up, the time to look again: the latest reset of those that are. */
export function exhaustedUntil({ fiveHour, weekly }: Usage, now: number): string | undefined {
  const full = [fiveHour, weekly].filter((l) => l && l.percent >= 100);
  if (!full.length) return undefined;
  const resets = full.map((l) => Date.parse(l?.resetsAt ?? "")).filter((t) => t > now);
  // No reset time to go by: ask again in a few minutes.
  return new Date(resets.length ? Math.max(...resets) : now + 5 * 60_000).toISOString();
}

type Agents = {
  limitCutOffs(): { id: string; notBefore?: string; cli?: AgentCliId; host?: string }[];
  deferLimitResume(id: string, notBefore: string): void;
  clearLimitCutOff(id: string): void;
  resumeCutOff(id: string, text: string): Promise<void>;
};

/**
 * Resumes the sessions the usage limit cut off, once the plan's usage says it has reset, one at a
 * time (each wakes an agent process). `tick` is run every so often.
 */
export class LimitResumer {
  private busy = false;
  /** How many times an account has changed: what was read before one says nothing after it. */
  private changes = 0;

  accountChanged() {
    this.changes++;
  }

  constructor(
    private readonly opts: {
      agents: Agents;
      enabled: () => boolean;
      /** The usage of the plan an agent CLI is logged in with on a host. */
      usage: (cli: AgentCliId, host: string) => Promise<Usage>;
      /** Takes a resume that couldn't be sent (main holds it for the turn's end on a conflict). */
      failed: (id: string, text: string, e: unknown) => void;
      gapMs: number;
      now?: () => number;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {}

  async tick(): Promise<void> {
    const { agents, enabled, usage, failed, gapMs, sleep } = this.opts;
    if (this.busy) return;
    const marked = agents.limitCutOffs();
    // Turned off: what's marked is forgotten, so turning it on later wakes nothing old.
    if (!enabled()) {
      for (const { id } of marked) agents.clearLimitCutOff(id);
      return;
    }
    const now = (this.opts.now ?? Date.now)();
    const due = marked.filter((m) => !m.notBefore || Date.parse(m.notBefore) <= now);
    if (!due.length) return;
    this.busy = true;
    try {
      // Each CLI's sessions on a machine wait for its login's own plan.
      const plans = new Map<string, { cli: AgentCliId; host: string; waiting: string[] }>();
      for (const { id, cli = "claude", host = DEFAULT_HOST } of due) {
        const key = `${cli} ${host}`;
        const plan = plans.get(key) ?? { cli, host, waiting: [] };
        plan.waiting.push(id);
        plans.set(key, plan);
      }
      const ready: string[] = [];
      const look = async ({ cli, host, waiting }: { cli: AgentCliId; host: string; waiting: string[] }) => {
        try {
          const before = this.changes;
          const read = await usage(cli, host);
          // Read from the account before: the next tick asks again.
          if (before !== this.changes) return;
          // Codex's usage is from its source alone: one that says nothing is no sign the limit has reset.
          const until =
            cli === "codex" && !read.fiveHour && !read.weekly
              ? new Date(now + RETRY_MS).toISOString()
              : exhaustedUntil(read, now);
          if (until) for (const id of waiting) agents.deferLimitResume(id, until);
          else ready.push(...waiting);
        } catch (e) {
          // A machine that's away, or whose client is too old to say, is asked again on the next tick.
          if (!(e instanceof HostError)) console.error(`reading ${cli}'s usage on ${host} to resume:`, e);
        }
      };
      await Promise.all([...plans.values()].map(look));
      await resumeTurns(
        new Map(ready.map((id) => [id, LIMIT_RESUME_PROMPT])),
        (id, text) => agents.resumeCutOff(id, text),
        gapMs,
        sleep,
        (id, e) => failed(id, LIMIT_RESUME_PROMPT, e),
      );
    } finally {
      this.busy = false;
    }
  }
}

/** settings.json's `resumeAfterLimit`, read on every call so a change applies at once. */
export class ResumeAfterLimitSetting {
  constructor(private readonly configDir: string) {}

  get(): boolean {
    return loadSettings(this.configDir).resumeAfterLimit;
  }

  set(enabled: boolean): boolean {
    editSettings(this.configDir, (raw) => {
      raw.resumeAfterLimit = enabled;
    });
    return this.get();
  }
}

const Body = z.object({ enabled: z.boolean() });

/** /api/settings/resume-after-limit (Admin › Accounts & defaults). */
export const resumeAfterLimitRoutes = (setting: ResumeAfterLimitSetting) =>
  new Hono()
    .get("/", (c) => c.json({ enabled: setting.get() }))
    .put("/", withBody(Body), (c) => c.json({ enabled: setting.set(c.var.body.enabled) }));
