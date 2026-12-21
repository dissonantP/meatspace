import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { SessionWork, SubagentRun, WorkflowAgent, WorkflowRun, WorkStatus } from "@meatspace/shared";
import { transcriptPath } from "./transcripts";

/** An unfinished agent whose transcript was written to within this long is running; one that's gone quiet is stalled (its process died). */
const QUIET_MS = 10 * 60_000;
/** How many finished runs and subagents are listed, newest first; running ones always are. */
const RECENT = 20;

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

const statusOf = (finished: boolean, lastWrite: number, now: number): WorkStatus =>
  finished ? "done" : now - lastWrite < QUIET_MS ? "running" : "stalled";

/** A one-line summary of what an agent returned: its text, or its structured result as JSON. */
const summarize = (result: unknown): string | undefined => {
  const text = typeof result === "string" ? result : result === undefined ? "" : JSON.stringify(result);
  const line = text.replace(/\s+/g, " ").trim();
  return line ? (line.length > 300 ? `${line.slice(0, 300)}…` : line) : undefined;
};

/** What a session's transcript says of its workflow runs: the name each was launched with and how it ended, if it has. */
type RunNotes = { name: string; ended?: "completed" | "failed" | "killed" | "stopped" };

/**
 * The runs the transcript text names, by run id. Raw JSONL text: a newline in a tool result is the two characters `\n`.
 * A launch's result gives the task id and run id; a `<task-notification>` for that task id, written when the workflow
 * ends, is the completion signal (a run without one is still going, or lost).
 */
export function scanRuns(text: string, runs: Map<string, RunNotes & { taskId: string }>) {
  for (const m of text.matchAll(
    /Workflow launched in background\. Task ID: (\w+)\\nSummary: (.*?)\\n[\s\S]{0,2000}?Run ID: (wf_[\w-]+)/g,
  )) {
    if (m[1] && m[2] && m[3]) runs.set(m[3], { taskId: m[1], name: m[2] });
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

function workflowRun(
  dir: string,
  id: string,
  notes: (RunNotes & { taskId?: string }) | undefined,
  now: number,
): WorkflowRun & { at: number } {
  const journal = join(dir, "journal.jsonl");
  const results = new Map<string, unknown>();
  const started: { agentId: string; label?: string; phase?: string }[] = [];
  for (const line of read(journal).split("\n")) {
    const e = json(line);
    const agentId = str(e.agentId);
    if (!agentId) continue;
    if (e.type === "started") started.push({ agentId, label: str(e.label), phase: str(e.phase) });
    else if (e.type === "result") results.set(agentId, e.result);
  }
  const agents: WorkflowAgent[] = started.map(({ agentId, label, phase }) => {
    const done = results.has(agentId);
    const result = done ? summarize(results.get(agentId)) : undefined;
    return {
      id: agentId,
      label: label ?? agentId,
      ...(phase && { phase }),
      status: statusOf(done, mtime(join(dir, `agent-${agentId}.jsonl`)), now),
      ...(result && { result }),
    };
  });
  const at = Math.max(mtime(journal), ...agents.map((a) => mtime(join(dir, `agent-${a.id}.jsonl`))));
  // The transcript's notice is the end of a run; one without is still going while anything of it is written, else lost.
  const status: WorkStatus = notes?.ended
    ? notes.ended === "completed"
      ? "done"
      : "stopped"
    : statusOf(false, at, now);
  return { id, ...(notes && { name: notes.name }), ...(notes?.taskId && { taskId: notes.taskId }), status, agents, at };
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
      status: statusOf(meta.finished === true, at, now),
      ...(toolUseId && { toolUseId }),
      at,
    });
  }
  return runs;
}

/** Running ones first, then the newest finished, each newest first. */
function recent<T extends { status: WorkStatus; at: number }>(runs: T[]): Omit<T, "at">[] {
  const byNewest = [...runs].sort((a, b) => b.at - a.at);
  const open = byNewest.filter((r) => r.status === "running");
  const rest = byNewest.filter((r) => r.status !== "running").slice(0, RECENT);
  return [...open, ...rest].map(({ at: _, ...run }) => run);
}

/**
 * The workflow runs and subagents of session `id`, read from where Claude Code keeps them: `<session>/subagents/` has
 * an `agent-<id>.jsonl` and `.meta.json` per subagent, and `workflows/<run id>/` a `journal.jsonl` (an event for each
 * agent's start and result) with the agents' own transcripts.
 */
export function readSessionWork(projectsDir: string, id: string, now = Date.now()): SessionWork {
  const sessionDir = readdirSync(projectsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => join(projectsDir, d.name, id, "subagents"))
    .find((dir) => existsSync(dir));
  if (!sessionDir) return { workflows: [], subagents: [] };
  const runsDir = join(sessionDir, "workflows");
  const runIds = existsSync(runsDir) ? readdirSync(runsDir) : [];
  const notes = runIds.length
    ? runNotes(transcriptPath(projectsDir, id))
    : new Map<string, RunNotes & { taskId: string }>();
  const workflows = runIds.map((run) => workflowRun(join(runsDir, run), run, notes.get(run), now));
  return { workflows: recent(workflows), subagents: recent(subagents(sessionDir, now)) };
}
