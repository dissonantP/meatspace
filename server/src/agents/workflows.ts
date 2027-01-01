import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { SessionWork, SubagentRun, WorkflowAgent, WorkflowRun, WorkStatus } from "@meatspace/shared";
import { transcriptPath } from "./transcripts";

/** An unfinished agent or run whose transcript was written to within this long is still going. */
const QUIET_MS = 10 * 60_000;

const read = (file: string): string => (existsSync(file) ? readFileSync(file, "utf8") : "");
const mtime = (file: string): number => (existsSync(file) ? statSync(file).mtimeMs : 0);
const json = (text: string): Record<string, unknown> => {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
};
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** Whether the user interrupted the agent: Claude Code says so in the transcript's last line, and never marks it finished. */
function interrupted(file: string): boolean {
  const size = statSync(file).size;
  const buf = Buffer.alloc(Math.min(size, 4096));
  const fd = openSync(file, "r");
  try {
    readSync(fd, buf, 0, buf.length, size - buf.length);
  } finally {
    closeSync(fd);
  }
  const { message } = json(buf.toString("utf8").trimEnd().split("\n").at(-1) ?? "") as {
    message?: { content?: { text?: string }[] | string };
  };
  const content = message?.content;
  const text = typeof content === "string" ? content : content?.[0]?.text;
  return !!text?.startsWith("[Request interrupted by user");
}

const statusOf = (finished: boolean, lastWrite: number, now: number): WorkStatus =>
  finished ? "done" : now - lastWrite < QUIET_MS ? "running" : "stalled";

/** A one-line summary of what an agent returned: its text, or its structured result as JSON. */
const summarize = (result: unknown): string | undefined => {
  const text = typeof result === "string" ? result : result === undefined ? "" : JSON.stringify(result);
  const line = text.replace(/\s+/g, " ").trim();
  return line ? (line.length > 300 ? `${line.slice(0, 300)}…` : line) : undefined;
};

/**
 * What a session's transcript says of its workflow runs: the name each was launched with, when it was launched (again
 * for each resume, by task id) and how it ended, if it has.
 */
type RunNotes = { name: string; ended?: "completed" | "failed" | "killed" | "stopped"; launches: Map<string, number> };

/**
 * The runs the transcript text names, by run id. Raw JSONL text: a newline in a tool result is the two characters `\n`.
 * A launch's result gives the task id and run id; a `<task-notification>` for that task id, written when the workflow
 * ends, is the completion signal (a run without one is still going, or lost).
 */
export function scanRuns(text: string, runs: Map<string, RunNotes & { taskId: string }>) {
  for (const m of text.matchAll(
    /Workflow launched in background\. Task ID: (\w+)\\nSummary: (.*?)\\n[\s\S]{0,2000}?Run ID: (wf_[\w-]+)/g,
  )) {
    if (!m[1] || !m[2] || !m[3]) continue;
    const end = text.indexOf("\n", m.index);
    const line = text.slice(text.lastIndexOf("\n", m.index) + 1, end < 0 ? text.length : end);
    const launches = new Map(runs.get(m[3])?.launches);
    const at = Date.parse(/"timestamp":"([^"]+)"/.exec(line)?.[1] ?? "");
    if (!Number.isNaN(at) && !launches.has(m[1])) launches.set(m[1], at);
    runs.set(m[3], { taskId: m[1], name: m[2], launches });
  }
  for (const m of text.matchAll(/<task-notification>[\s\S]*?<\/task-notification>/g)) {
    const taskId = /<task-id>([^<]+)<\/task-id>/.exec(m[0])?.[1];
    const status = /<status>(completed|failed|killed|stopped)<\/status>/.exec(m[0])?.[1] as RunNotes["ended"];
    const run = status && [...runs.values()].find((r) => r.taskId === taskId);
    if (run) run.ended = status;
  }
}

/** Each transcript read so far, with how far: a session's transcript can be tens of MB, and only its end changes. */
const scanned = new Map<string, { offset: number; runs: Map<string, RunNotes & { taskId: string }> }>();

/** The runs a session's transcript names, reading only what was added since it was last asked. */
function runNotes(file: string | undefined): Map<string, RunNotes & { taskId: string }> {
  if (!file) return new Map();
  const state = scanned.get(file) ?? { offset: 0, runs: new Map() };
  const size = statSync(file).size;
  if (size < state.offset) Object.assign(state, { offset: 0, runs: new Map() });
  if (size > state.offset) {
    const buf = Buffer.alloc(size - state.offset);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buf, 0, buf.length, state.offset);
    } finally {
      closeSync(fd);
    }
    // Only whole lines: the last may be half written, and a character may be split across reads.
    const end = buf.lastIndexOf(10) + 1;
    scanRuns(buf.subarray(0, end).toString("utf8"), state.runs);
    state.offset += end;
  }
  scanned.set(file, state);
  return state.runs;
}

/** A run as read: all its jobs' agents, in the order they started. */
export type Run = Pick<WorkflowRun, "id" | "name" | "taskId" | "status" | "agents">;

type Attempt = { agentId: string; key: string; launch: number; label?: string; phase?: string };

/**
 * The jobs of a run's journal, each by its latest attempt, in the order those started. Resuming a run starts its
 * unfinished jobs (and some finished ones) again, so an attempt replaces one of the same key from an earlier launch: an
 * unfinished one first. A job whose prompt changed has a new key, so failing that it replaces an unfinished one with its
 * label and phase. Attempts of one launch are separate jobs (the same prompt run several times on purpose), unless
 * they're the same agent. A start with no transcript and no result has no agent behind it (a resume notes such).
 */
function attempts(dir: string, events: Record<string, unknown>[], launches: number[], results: Set<string>) {
  const jobs = new Map<string, Attempt>();
  for (const e of events) {
    const agentId = str(e.agentId);
    if (e.type !== "started" || !agentId) continue;
    const file = join(dir, `agent-${agentId}.jsonl`);
    const exists = existsSync(file);
    if (!exists && !results.has(agentId)) continue;
    let attempt = jobs.get(agentId);
    if (attempt) jobs.delete(agentId);
    else {
      // The file's birth, not its first line: that can be an attachment carried over from hours before.
      const at = exists ? statSync(file).birthtimeMs : Number.POSITIVE_INFINITY;
      const launch = launches.filter((l) => l <= at).length;
      const key = str(e.key) ?? agentId;
      attempt = { agentId, key, launch, label: str(e.label), phase: str(e.phase) };
      const { label, phase } = attempt;
      const earlier = [...jobs.values()].filter((a) => a.launch < launch);
      const unfinished = earlier.filter((a) => !results.has(a.agentId));
      const replaced =
        unfinished.find((a) => a.key === key) ??
        earlier.find((a) => a.key === key) ??
        unfinished.find((a) => label && a.label === label && a.phase === phase);
      if (replaced) jobs.delete(replaced.agentId);
    }
    jobs.set(agentId, attempt);
  }
  return [...jobs.values()];
}

function workflowRun(
  dir: string,
  id: string,
  notes: (RunNotes & { taskId: string }) | undefined,
  now: number,
): Run & { at: number } {
  const journal = join(dir, "journal.jsonl");
  const events = read(journal).split("\n").map(json);
  const results = new Map<string, unknown>();
  for (const e of events) {
    const agentId = str(e.agentId);
    if (e.type === "result" && agentId) results.set(agentId, e.result);
  }
  const jobs = attempts(dir, events, [...(notes?.launches.values() ?? [])], new Set(results.keys()));
  const written = (agentId: string) => mtime(join(dir, `agent-${agentId}.jsonl`));
  const at = Math.max(mtime(journal), ...jobs.map((a) => written(a.agentId)));
  // The transcript's notice is the end of a run; one without is still going while anything of it is written, else lost.
  const status: WorkStatus = notes?.ended
    ? notes.ended === "completed"
      ? "done"
      : "stopped"
    : statusOf(false, at, now);
  const agents: WorkflowAgent[] = jobs.map(({ agentId, label, phase }) => {
    const done = results.has(agentId);
    const result = done ? summarize(results.get(agentId)) : undefined;
    // A quiet unfinished agent of a live run is waiting to be run again; it's only stalled if the run is.
    const own = statusOf(done, written(agentId), now);
    return {
      id: agentId,
      label: label ?? agentId,
      ...(phase && { phase }),
      status: done
        ? "done"
        : notes?.ended
          ? "stopped"
          : status !== "running"
            ? "stalled"
            : own === "running"
              ? own
              : "waiting",
      ...(result && { result }),
    };
  });
  return { id, ...(notes && { name: notes.name, taskId: notes.taskId }), status, agents, at };
}

function subagents(dir: string, now: number): (SubagentRun & { at: number })[] {
  const runs: (SubagentRun & { at: number })[] = [];
  for (const file of readdirSync(dir)) {
    const id = /^agent-(\w+)\.jsonl$/.exec(file)?.[1];
    if (!id) continue;
    const meta = json(read(join(dir, `agent-${id}.meta.json`)));
    const at = mtime(join(dir, file));
    const toolUseId = str(meta.toolUseId);
    runs.push({
      id,
      description: str(meta.description) ?? id,
      status: interrupted(join(dir, file)) ? "stopped" : statusOf(meta.finished === true, at, now),
      ...(toolUseId && { toolUseId }),
      at,
    });
  }
  return runs;
}

const newestFirst = <T extends { at: number }>(runs: T[]): Omit<T, "at">[] =>
  [...runs].sort((a, b) => b.at - a.at).map(({ at: _, ...run }) => run);

/** Where Claude Code keeps session `id`'s subagents and workflows, if it has any. */
const sessionDirOf = (projectsDir: string, id: string): string | undefined =>
  // There's no projects folder until Claude Code has run here.
  (existsSync(projectsDir) ? readdirSync(projectsDir, { withFileTypes: true }) : [])
    .filter((d) => d.isDirectory())
    .map((d) => join(projectsDir, d.name, id, "subagents"))
    .find((dir) => existsSync(dir));

const runIdsIn = (sessionDir: string): string[] => {
  const runsDir = join(sessionDir, "workflows");
  return existsSync(runsDir) ? readdirSync(runsDir) : [];
};

/**
 * The workflow runs of session `id`, newest first, or only the one named: each in `<session>/subagents/workflows/<run
 * id>/`, a `journal.jsonl` (an event for each agent's start and result) with the agents' own transcripts.
 */
export function readRuns(projectsDir: string, id: string, now = Date.now(), only?: string): Run[] {
  const sessionDir = sessionDirOf(projectsDir, id);
  if (!sessionDir) return [];
  const runIds = runIdsIn(sessionDir).filter((run) => !only || run === only);
  if (!runIds.length) return [];
  const notes = runNotes(transcriptPath(projectsDir, id));
  return newestFirst(runIds.map((run) => workflowRun(join(sessionDir, "workflows", run), run, notes.get(run), now)));
}

/** The phase the run is in: that of its newest running agent, else of its newest unfinished one, else of its last. */
export function currentPhase(agents: { phase?: string; status: WorkStatus }[]): string | undefined {
  const open = agents.filter((a) => a.status !== "done");
  return (open.findLast((a) => a.status === "running") ?? open.at(-1) ?? agents.at(-1))?.phase;
}

/** A run as it's polled: its unfinished agents, running ones first, and only a count of the finished. */
function polled({ agents, ...run }: Run): WorkflowRun {
  const open = agents.filter((a) => a.status !== "done");
  const phase = currentPhase(agents);
  return {
    ...run,
    ...(phase && { phase }),
    agents: [...open.filter((a) => a.status === "running"), ...open.filter((a) => a.status !== "running")],
    done: agents.length - open.length,
  };
}

/** The finished agents of one of the session's runs, with their results. */
export const readFinishedAgents = (projectsDir: string, id: string, run: string): WorkflowAgent[] =>
  readRuns(projectsDir, id, Date.now(), run)[0]?.agents.filter((a) => a.status === "done") ?? [];

/**
 * What session `id` delegated that's still going, from where Claude Code keeps it: its workflow runs (see `readRuns`)
 * and its subagents, an `agent-<id>.jsonl` and `.meta.json` each in `<session>/subagents/`.
 */
export function readSessionWork(projectsDir: string, id: string, now = Date.now()): SessionWork {
  const sessionDir = sessionDirOf(projectsDir, id);
  if (!sessionDir) return { workflows: [], subagents: [] };
  const going = <T extends { status: WorkStatus }>(items: T[]) => items.filter((i) => i.status === "running");
  return {
    workflows: going(readRuns(projectsDir, id, now)).map(polled),
    subagents: going(newestFirst(subagents(sessionDir, now))),
  };
}
