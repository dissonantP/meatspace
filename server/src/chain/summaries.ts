import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ActivityEvent,
  type AgentSession,
  plainReply,
  type RewriteEstimate,
  splitBriefing,
} from "@meatspace/shared";
import { z } from "zod";
import type { ActivityLog } from "../activity/log";
import type { AgentManager } from "../agents/manager";
import { agentName, otherHosts } from "../agents/off-machine";
import { writeJsonFile } from "../json-file";
import type { MachineLevels } from "../machines/levels";
import type { SpaceStore } from "../spaces/store";
import type { PromptSource } from "./prompts";
import type { Summarizer } from "./summarizer";

/** A space in a subtree: its id, its names from the top of the tree down, and its children. */
type Branch = { id: string; path: string[]; children: Branch[] };

/** A title on one line, so it can't pose as more of a prompt than a title. */
export const oneLine = (title: string) => title.replace(/\s+/g, " ");

/** Agent sessions by the space they're on. */
const sessionsBySpace = (sessions: AgentSession[]) => {
  const by = new Map<string, AgentSession[]>();
  for (const s of sessions) if (s.spaceId) by.set(s.spaceId, [...(by.get(s.spaceId) ?? []), s]);
  return by;
};

/** The space `id` and everything under it, with names as SpaceStore.path gives them. */
function spaceBranch(spaces: SpaceStore, id: string): Branch {
  return {
    id,
    path: spaces.path(id).map(oneLine),
    children: spaces.children(id).map((c) => spaceBranch(spaces, c.id)),
  };
}

/** A cached summary; a session's also has `upTo`, the pos of the last event folded into it. */
const Entry = z.object({
  version: z.string(),
  text: z.string(),
  upTo: z.number().optional(),
  /** When the text was written. */
  at: z.iso.datetime().optional(),
  /** The PROMPTS it was written with; an entry from other prompts is written again from scratch. */
  prompts: z.number().optional(),
  /** For a space's: the other machines whose agents' work it covers. */
  hosts: z.array(z.string()).optional(),
});
type Entry = z.infer<typeof Entry>;
const Cached = z.record(z.string(), Entry);

export type SummariesOptions = {
  spaces: SpaceStore;
  agents: AgentManager;
  activity: ActivityLog;
  summarize: Summarizer;
  /** The space summary prompt, as edited in Admin. */
  prompts: PromptSource;
  /** The most the summarizer takes in one prompt, in characters; a longer log is folded in in parts. */
  inputChars: number;
  levels: MachineLevels;
  dataDir: string;
};

/**
 * Branch summaries: each space's summary of its subtree's activity, built bottom-up from its
 * children's summaries and its own sessions', each session's from its activity log. Each summary
 * is cached with a version of its inputs (a session's: its last event; a space's: its inputs'
 * versions) and written again only when read after that changes. A session's summary rolls: a
 * refresh gives the summarizer the previous summary and only the events since it. Concurrent reads of one summary
 * share its run. A space or session with nothing to summarize has an empty summary, and one with
 * a single input passes it up as it is, so neither runs the summarizer. The cache is kept in
 * `<data>/summaries.json`. The user's covers everything; agents are given `heard`, which leaves out the work of agents
 * on machines that aren't heard (see MachineLevels).
 */
export class BranchSummaries {
  private readonly file: string;
  private cache: z.infer<typeof Cached>;
  /** Runs writing a unit's summary now; a `fresh` one writes it from scratch, for a rewrite. */
  private readonly running = new Map<string, { version: string; text: Promise<string>; fresh: boolean }>();
  /** Units a rewrite is writing again from scratch: their summaries so far are ignored until written. */
  private readonly fresh = new Set<string>();
  /** Per session, its log's last pos when last read, and the pos of the last event a summary keeps then. */
  private readonly kept = new Map<string, { last: number; kept: number }>();
  /** Told of each summary written, while a rewrite runs. */
  private onWritten: (unit: string) => void = () => {};

  constructor(private readonly opts: SummariesOptions) {
    this.file = join(opts.dataDir, "summaries.json");
    this.cache = existsSync(this.file) ? Cached.parse(JSON.parse(readFileSync(this.file, "utf8"))) : {};
  }

  /** The space's branch summary, as the user reads it; empty if nothing under it has any activity. */
  space(spaceId: string): Promise<string> {
    const branch = spaceBranch(this.opts.spaces, spaceId);
    return this.ofBranch(branch, sessionsBySpace(this.opts.agents.list()));
  }

  /**
   * The space's branch summary as agents may read it. With an agent under it that isn't heard, it's the summaries of
   * the rest put one after the other, so it costs no run of its own.
   */
  heard(spaceId: string): Promise<string> {
    return this.heardOf(spaceBranch(this.opts.spaces, spaceId), sessionsBySpace(this.opts.agents.list()));
  }

  private async heardOf(branch: Branch, sessions: Map<string, AgentSession[]>): Promise<string> {
    const { levels } = this.opts;
    if (levels.allHeard(hostsUnder(branch, sessions))) return this.ofBranch(branch, sessions);
    return joined(
      await Promise.all([
        ...(sessions.get(branch.id) ?? [])
          .filter((s) => levels.heard(s))
          .map(async (s) => ({ label: sessionLabel(s), text: await this.session(s, branch.path) })),
        ...branch.children.map(async (c) => ({ label: spaceLabel(c), text: await this.heardOf(c, sessions) })),
      ]),
    );
  }

  /** The other machines whose agents' work `heard` covers. */
  heardHosts(spaceId: string): string[] {
    const { spaces, agents, levels } = this.opts;
    const under = spaces.subtree(spaceId);
    return otherHosts(agents.list().filter((s) => s.spaceId && under.has(s.spaceId) && levels.heard(s)));
  }

  /**
   * `heard`, waiting at most `ms` for it to be brought up to date: after that,
   * the last one written (empty if none) with `fresh: false`, while the refresh carries on in the
   * background and is cached for the next read. A deep tree refreshes one summarizer run per level,
   * in series, which can outlast a tool call's timeout.
   */
  async spaceWithin(spaceId: string, ms: number): Promise<{ text: string; fresh: boolean }> {
    const pending = this.heard(spaceId);
    // A refresh that fails after we stopped waiting has no reader; the next read tries again.
    pending.catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((r) => {
      timer = setTimeout(r, ms, undefined);
    });
    try {
      const text = await Promise.race([pending, late]);
      if (text !== undefined) return { text, fresh: true };
    } finally {
      clearTimeout(timer);
    }
    return { text: this.lastHeard(spaceId) ?? "", fresh: false };
  }

  /** The space's branch summary as last written, as the user reads it, without writing a new one (it may be out of date). */
  lastWritten(spaceId: string): string | undefined {
    return this.cache[`space:${spaceId}`]?.text;
  }

  /** `heard`, from what was last written. */
  lastHeard(spaceId: string): string | undefined {
    const sessions = sessionsBySpace(this.opts.agents.list());
    const { levels } = this.opts;
    const last = (branch: Branch): string | undefined => {
      const entry = this.cache[`space:${branch.id}`];
      if (levels.allHeard(entry?.hosts ?? hostsUnder(branch, sessions))) return entry?.text;
      return joined([
        ...(sessions.get(branch.id) ?? [])
          .filter((s) => levels.heard(s))
          .map((s) => ({ label: sessionLabel(s), text: this.cache[`session:${s.id}`]?.text ?? "" })),
        ...branch.children.map((c) => ({ label: spaceLabel(c), text: last(c) ?? "" })),
      ]);
    };
    return last(spaceBranch(this.opts.spaces, spaceId));
  }

  /**
   * The session's summary of all its activity; empty if it has none. A refresh folds the events
   * since the previous summary into it, in as many parts as the summarizer's input needs.
   */
  session(session: AgentSession, place: string[]): Promise<string> {
    return this.cached(`session:${session.id}`, this.sessionVersion(session.id, place), async (prev) => {
      const from = prev?.upTo ?? 0;
      const events = this.opts.activity.events(session.id).filter((e) => e.pos > from);
      const lines = logLines(events);
      let text = prev?.text ?? "";
      const head = (summary: string) => this.sessionHead(session, place, summary);
      for (const part of parts(lines, this.opts.inputChars, () => head(text).length))
        text = await this.opts.summarize([head(text), ...part].join("\n"));
      return { text, upTo: events.at(-1)?.pos ?? from };
    });
  }

  /** The fixed start of a session summary's prompt, before its log lines; `summary` is the one so far. */
  private sessionHead(session: AgentSession, place: string[], summary: string): string {
    const prompt = this.opts.prompts.get("summary");
    return [
      "You summarize an AI agent's activity for the agents that lead it.",
      summary
        ? "Write a new summary of all its work: the summary so far with the new log folded in."
        : "Write a summary of its work.",
      prompt.text,
      prompt.safety,
      "Reply with the summary only.",
      "",
      `Agent: ${agentName(session)}, in space ${place.join(" / ")}.`,
      ...(summary ? ["Summary so far:", summary, ""] : []),
      summary ? "New log since then, oldest first:" : "Log, oldest first:",
    ].join("\n");
  }

  /**
   * What rewriting every summary already written would take: the spaces that have one, with
   * everything under them, written again from the start of each log. Calls count the session
   * summaries' parts and the spaces' combining; tokens, the session prompts' size.
   */
  rewriteEstimate(): Omit<RewriteEstimate, "model"> {
    const plan = this.rewritePlan();
    let lineCount = 0;
    let calls = 0;
    let chars = 0;
    let sessions = 0;
    /** Whether the branch has anything to summarize, counting its calls on the way. */
    const walk = (branch: Branch): boolean => {
      let inputs = 0;
      for (const s of plan.sessions.get(branch.id) ?? []) {
        const lines = logLines(this.opts.activity.events(s.id));
        if (!lines.length) continue;
        sessions++;
        inputs++;
        lineCount += lines.length;
        const head = this.sessionHead(s, branch.path, "").length;
        for (const part of parts(lines, this.opts.inputChars, () => head)) {
          calls++;
          chars += head + part.reduce((n, l) => n + 1 + l.length, 0);
        }
      }
      for (const c of branch.children) if (walk(c)) inputs++;
      if (inputs > 1) calls++;
      return inputs > 0;
    };
    for (const b of plan.branches) walk(b);
    return { sessions, logLines: lineCount, calls, tokens: Math.ceil(chars / CHARS_PER_TOKEN) };
  }

  /**
   * Writes every summary already written again, from the start of each log, with the current
   * prompts (see rewriteEstimate); `onWritten` is called as each summary in it is done, with how
   * many there are.
   */
  async rewrite(onWritten: (done: number, total: number) => void = () => {}): Promise<void> {
    const plan = this.rewritePlan();
    const units = new Set([
      ...[...plan.spaceIds].map((id) => `space:${id}`),
      ...[...plan.sessions.values()].flat().map((s) => `session:${s.id}`),
    ]);
    // Written again from scratch, while the summaries so far stay readable, and stay if it fails.
    for (const unit of units) this.fresh.add(unit);
    // Each unit counts once, though new activity during the rewrite may write it again.
    const written = new Set<string>();
    onWritten(0, units.size);
    this.onWritten = (unit) => {
      if (!units.has(unit) || written.has(unit)) return;
      written.add(unit);
      onWritten(written.size, units.size);
    };
    try {
      const results = await Promise.allSettled(plan.branches.map((b) => this.ofBranch(b, plan.sessions)));
      const failed = results.find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
    } finally {
      this.onWritten = () => {};
      this.fresh.clear();
    }
  }

  /** The topmost spaces with a summary written, their branches, and the sessions in them by space. */
  private rewritePlan() {
    const { spaces, agents } = this.opts;
    const written = Object.keys(this.cache).flatMap((unit) => {
      const id = unit.startsWith("space:") ? unit.slice("space:".length) : undefined;
      return id && spaces.has(id) ? [id] : [];
    });
    const tops = written.filter((id) => !written.some((o) => o !== id && spaces.subtree(o).has(id)));
    const branches = tops.map((id) => spaceBranch(spaces, id));
    const spaceIds = new Set(tops.flatMap((id) => [...spaces.subtree(id)]));
    const sessions = new Map([...sessionsBySpace(agents.list())].filter(([id]) => spaceIds.has(id)));
    return { branches, spaceIds, sessions };
  }

  /**
   * A session summary's version: the last event it keeps (noise doesn't change it) and the space
   * path it names. The log is read again only when it has grown.
   */
  private sessionVersion(id: string, place: string[]): string {
    const last = this.opts.activity.last(id);
    let memo = this.kept.get(id);
    if (memo?.last !== last) {
      const kept = this.opts.activity.events(id).findLast((e) => describeEvent(e) !== undefined)?.pos ?? 0;
      memo = { last, kept };
      this.kept.set(id, memo);
    }
    return JSON.stringify([memo.kept, place]);
  }

  /** The version of a branch's inputs: its sessions' and its children's versions, and its titles. */
  private version(branch: Branch, sessions: Map<string, AgentSession[]>): string {
    const own = (sessions.get(branch.id) ?? []).map((s) => [s.id, this.sessionVersion(s.id, branch.path)]);
    const children = branch.children.map((c) => this.version(c, sessions));
    return createHash("sha256")
      .update(JSON.stringify([branch.path, own, children]))
      .digest("hex")
      .slice(0, 16);
  }

  private async ofBranch(branch: Branch, sessions: Map<string, AgentSession[]>): Promise<string> {
    return this.cached(`space:${branch.id}`, this.version(branch, sessions), async () => ({
      text: await this.combine(branch, sessions),
      hosts: hostsUnder(branch, sessions),
    }));
  }

  /** rewriteEstimate counts its calls the same way: none for no inputs or one, one for more. */
  private async combine(branch: Branch, sessions: Map<string, AgentSession[]>) {
    const own = (sessions.get(branch.id) ?? []).map(async (s) => ({
      label: sessionLabel(s),
      text: await this.session(s, branch.path),
    }));
    const children = branch.children.map(async (c) => ({
      label: spaceLabel(c),
      text: await this.ofBranch(c, sessions),
    }));
    const inputs = (await Promise.all([...own, ...children])).filter((i) => i.text);
    if (inputs.length <= 1) return inputs[0]?.text ?? "";
    const prompt = this.opts.prompts.get("summary");
    return this.opts.summarize(
      [
        "You combine summaries of the work in one space (a place where work lives; spaces nest) and the spaces inside it, for the agents that lead it. Call them spaces.",
        "Write one summary of the activity in the space and everything inside it.",
        prompt.text,
        prompt.safety,
        "Reply with the summary only.",
        "",
        `Space: ${branch.path.join(" / ")}`,
        "",
        joined(inputs),
      ].join("\n"),
    );
  }

  /** The unit's cached text if its version matches; otherwise `compute`, given the previous entry, and cache it. */
  private cached(
    unit: string,
    version: string,
    compute: (prev: Entry | undefined) => Promise<Omit<Entry, "version">>,
  ): Promise<string> {
    const fresh = this.fresh.has(unit);
    const cached = this.cache[unit];
    const hit = cached?.prompts === PROMPTS && !fresh ? cached : undefined;
    if (hit?.version === version) return Promise.resolve(hit.text);
    const run = this.running.get(unit);
    if (run?.version === version && run.fresh === fresh) return run.text;
    const text = compute(hit).then((entry) => {
      this.cache = { ...this.cache, [unit]: { version, ...entry, at: new Date().toISOString(), prompts: PROMPTS } };
      this.save();
      this.fresh.delete(unit);
      this.onWritten(unit);
      return entry.text;
    });
    this.running.set(unit, { version, text, fresh });
    const done = () => {
      if (this.running.get(unit)?.text === text) this.running.delete(unit);
    };
    text.then(done, done);
    return text;
  }

  private save() {
    writeJsonFile(this.file, this.cache);
  }
}

/** The most of one summary a combine takes, so summaries don't grow level by level up a deep tree. */
const MAX_INPUT = 4000;
const cap = (t: string) => (t.length > MAX_INPUT ? `${t.slice(0, MAX_INPUT)} […rest left out…]` : t);

type Input = { label: string; text: string };
const sessionLabel = (s: AgentSession) => `Agent ${agentName(s)}, in this space`;
const spaceLabel = (b: Branch) => `Space ${b.path.join(" / ")}`;
/** The inputs that say anything, each under its label; one alone as it is. */
const joined = (inputs: Input[]): string => {
  const some = inputs.filter((i) => i.text);
  return some.length <= 1 ? (some[0]?.text ?? "") : some.map((i) => `### ${i.label}\n${cap(i.text)}`).join("\n\n");
};

/** The other machines with an agent in the branch. */
const hostsUnder = (branch: Branch, sessions: Map<string, AgentSession[]>): string[] =>
  otherHosts([
    ...(sessions.get(branch.id) ?? []),
    ...branch.children.flatMap((c) => hostsUnder(c, sessions).map((host) => ({ host }))),
  ]);

/** Bump when the prompts change, so summaries written with the old ones are written again. */
const PROMPTS = 5;

/** An event's time as "YYYY-MM-DD HH:MM" in the server's time zone (on the Pi, the user's). */
export const localTime = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** Roughly how many characters of ordinary text make a token, for the rewrite's estimate. */
const CHARS_PER_TOKEN = 4;

/**
 * `lines` in parts for the summarizer: each as many lines as fit in `limit` characters after the
 * prompt's head (`headSize`, asked as each part starts), at least one.
 */
function* parts(lines: string[], limit: number, headSize: () => number): Generator<string[]> {
  let part: string[] = [];
  let size = 0;
  for (const [i, line] of lines.entries()) {
    if (part.length === 0) size = headSize();
    part.push(line);
    size += 1 + line.length;
    const next = lines[i + 1];
    if (next === undefined || size + 1 + next.length > limit) {
      yield part;
      part = [];
    }
  }
}

/** Longest bit of text kept from one event. */
const MAX_TEXT = 600;
/** A long text keeps its start and its end (an agent's closing question is at the end), marking the middle left out. */
const cut = (t: string) =>
  t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT / 2)} […middle left out…] ${t.slice(-MAX_TEXT / 2)}` : t;

/** Events as log lines, leaving out noise (thoughts, mode changes, answers). */
function logLines(events: ActivityEvent[]): string[] {
  return events.flatMap((e) => {
    const line = describeEvent(e);
    return line ? [`${localTime(e.ts)} ${line}`] : [];
  });
}

export function describeEvent(e: ActivityEvent): string | undefined {
  switch (e.type) {
    case "session_crashed":
      return `crashed: ${e.reason}`;
    case "prompt": {
      // Without a briefing on top: what's in it is other agents' work, already in their own logs.
      const { briefing, text } = splitBriefing(e.text);
      return `prompted${briefing ? " (with a briefing on other agents' work)" : ""}: ${cut(text)}`;
    }
    case "message":
      return e.role === "agent" ? `said: ${cut(plainReply(e.text))}` : undefined;
    case "turn_end":
      return `turn ended: ${e.stopReason}`;
    case "tool_call":
      // Reading a summary isn't news, and mustn't make the summary it read out of date.
      return e.title && !e.title.includes("branch_summary")
        ? `tool ${e.title}${e.status ? ` (${e.status})` : ""}`
        : undefined;
    case "permission_request":
      return `asked permission: ${e.title ?? e.toolCallId}`;
    case "question_request":
      return `asked a question: ${cut(e.message)}`;
    case "error":
      return `error: ${cut(e.message)}`;
    default:
      return undefined;
  }
}

/**
 * A summary written for the person reading it: any "the user" the summarizer still wrote becomes
 * "you" (the prompt asks for that, but small models slip).
 */
export function toReader(text: string): string {
  return text
    .replace(/\bthe user's\b/g, "your")
    .replace(/\bThe user's\b/g, "Your")
    .replace(/\bthe user\b/g, "you")
    .replace(/\bThe user\b/g, "You");
}
