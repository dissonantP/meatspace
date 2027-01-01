import { appendFileSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { currentPhase, readFinishedAgents, readRuns, readSessionWork, scanRuns } from "./workflows";

const jsonl = (...events: object[]) => `${events.map((e) => JSON.stringify(e)).join("\n")}\n`;

const launch = jsonl({
  message: {
    content: [
      {
        content:
          "Workflow launched in background. Task ID: w1\nSummary: Find and gate bets\nTranscript dir: /x\nRun ID: wf_abc-123\nTo resume",
      },
    ],
  },
});
const notice = (status: string) =>
  jsonl({
    message: {
      content: `<task-notification>\n<task-id>w1</task-id>\n<status>${status}</status>\n<summary>Dynamic workflow "x" ${status}</summary>\n</task-notification>`,
    },
  });
const transcript = (...more: string[]) => [launch, ...more].join("");

function session() {
  const projects = mkdtempSync(join(tmpdir(), "projects-"));
  const subagents = join(projects, "-some-space", "s1", "subagents");
  const run = join(subagents, "workflows", "wf_abc-123");
  mkdirSync(run, { recursive: true });
  return { projects, subagents, run };
}

test("a workflow run lists its agents with phase, status and result, and names itself from the launch result", () => {
  const { projects, run } = session();
  writeFileSync(
    join(run, "journal.jsonl"),
    jsonl(
      { type: "launched" },
      { type: "started", key: "k1", agentId: "a1", label: "scout-1", phase: "Scout" },
      { type: "started", key: "k2", agentId: "a2", label: "audit-1", phase: "Audit" },
      { type: "result", key: "k1", agentId: "a1", result: { candidates: ["x"] } },
    ),
  );
  writeFileSync(join(run, "agent-a1.jsonl"), "{}\n");
  writeFileSync(join(run, "agent-a2.jsonl"), "{}\n");
  writeFileSync(join(projects, "-some-space", "s1.jsonl"), transcript());
  expect(readSessionWork(projects, "s1").subagents).toEqual([]);
  expect(readRuns(projects, "s1")).toEqual([
    {
      id: "wf_abc-123",
      name: "Find and gate bets",
      taskId: "w1",
      status: "running",
      agents: [
        { id: "a1", label: "scout-1", phase: "Scout", status: "done", result: '{"candidates":["x"]}' },
        { id: "a2", label: "audit-1", phase: "Audit", status: "running" },
      ],
    },
  ]);
});

test("an unfinished agent that went quiet is stalled, and a run with all agents done is still running while its journal is fresh", () => {
  const { projects, run } = session();
  writeFileSync(
    join(run, "journal.jsonl"),
    jsonl(
      { type: "started", key: "k1", agentId: "a1", label: "one" },
      { type: "started", key: "k2", agentId: "a2", label: "two" },
      { type: "result", key: "k1", agentId: "a1", result: "fine" },
    ),
  );
  writeFileSync(join(run, "agent-a2.jsonl"), "{}\n");
  const old = new Date(Date.now() - 3_600_000);
  for (const f of ["agent-a2.jsonl", "journal.jsonl"]) utimesSync(join(run, f), old, old);
  expect(readRuns(projects, "s1")[0]).toMatchObject({
    status: "stalled",
    agents: [{ status: "done", result: "fine" }, { status: "stalled" }],
  });
  writeFileSync(
    join(run, "journal.jsonl"),
    jsonl({ type: "started", agentId: "a1" }, { type: "result", agentId: "a1" }),
  );
  expect(readRuns(projects, "s1")[0]?.status).toBe("running");
});

test("plain subagents are listed with their description and whether they finished; none without a session folder", () => {
  const { projects, subagents } = session();
  writeFileSync(join(subagents, "agent-aaa.jsonl"), "{}\n");
  writeFileSync(join(subagents, "agent-aaa.meta.json"), JSON.stringify({ description: "Research it", finished: true }));
  writeFileSync(join(subagents, "agent-bbb.jsonl"), "{}\n");
  writeFileSync(join(subagents, "agent-bbb.meta.json"), JSON.stringify({ description: "Still going" }));
  expect(readSessionWork(projects, "s1").subagents).toEqual([
    { id: "bbb", description: "Still going", status: "running" },
  ]);
  expect(readSessionWork(projects, "other")).toEqual({ workflows: [], subagents: [] });
});

test("a subagent the user interrupted isn't running, until it's resumed", () => {
  const { projects, subagents } = session();
  const file = join(subagents, "agent-aaa.jsonl");
  const said = (text: string) => jsonl({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
  const running = () => readSessionWork(projects, "s1").subagents.map((s) => s.id);
  writeFileSync(join(subagents, "agent-aaa.meta.json"), JSON.stringify({ description: "Look it up" }));
  // The line before it is longer than what's read of the end.
  writeFileSync(file, said("x".repeat(10_000)));
  expect(running()).toEqual(["aaa"]);
  appendFileSync(file, said("[Request interrupted by user]"));
  expect(running()).toEqual([]);
  appendFileSync(file, said("Go on"));
  expect(running()).toEqual(["aaa"]);
});

test("a run is done once the transcript has its completion notice, and stopped if it failed", () => {
  const { projects, run } = session();
  writeFileSync(join(run, "journal.jsonl"), jsonl({ type: "started", agentId: "a1", label: "one" }));
  writeFileSync(join(run, "agent-a1.jsonl"), "{}\n");
  const file = join(projects, "-some-space", "s1.jsonl");
  writeFileSync(file, transcript());
  expect(readRuns(projects, "s1")[0]?.status).toBe("running");
  // Between phases every started agent is done, yet the run isn't until the notice comes (read as the file grows).
  writeFileSync(
    join(run, "journal.jsonl"),
    jsonl({ type: "started", agentId: "a1" }, { type: "result", agentId: "a1" }),
  );
  expect(readRuns(projects, "s1")[0]?.status).toBe("running");
  writeFileSync(file, transcript(notice("completed")));
  expect(readRuns(projects, "s1")[0]?.status).toBe("done");
  writeFileSync(file, transcript(notice("failed")));
  expect(readRuns(projects, "s1")[0]?.status).toBe("stopped");
});

test("a notice for another task doesn't end a run, and a task id is matched whole", () => {
  const runs = new Map();
  scanRuns(`${launch}${notice("completed").replace("<task-id>w1<", "<task-id>w10<")}`, runs);
  expect(runs.get("wf_abc-123")).toMatchObject({ taskId: "w1", name: "Find and gate bets" });
});

const launchAt = (taskId: string, at: number) =>
  jsonl({
    timestamp: new Date(at).toISOString(),
    message: {
      content: `Workflow launched in background. Task ID: ${taskId}\nSummary: Bets\nRun ID: wf_abc-123\nTo resume`,
    },
  });
const start = (agentId: string, key: string) => ({ type: "started", key, agentId, label: agentId });
const done = (agentId: string, key: string) => ({ type: "result", key, agentId, result: "ok" });

/** A run launched, then resumed after the `first` agents' transcripts were begun and before the `then` ones. */
function resumed(first: string[], then: string[], ...events: object[]) {
  const { projects, run } = session();
  const begin = (id: string) => writeFileSync(join(run, `agent-${id}.jsonl`), "{}\n");
  // File times come from a coarser clock than Date.now(), so leave a gap either side of the resume.
  const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  const launched = Date.now() - 60_000;
  first.forEach(begin);
  pause();
  const again = Date.now();
  pause();
  then.forEach(begin);
  writeFileSync(join(projects, "-some-space", "s1.jsonl"), launchAt("w1", launched) + launchAt("w2", again));
  writeFileSync(join(run, "journal.jsonl"), jsonl(...events));
  const statuses = () => Object.fromEntries(readRuns(projects, "s1")[0]?.agents.map((a) => [a.id, a.status]) ?? []);
  const quiet = (...files: string[]) => {
    const old = new Date(Date.now() - 3_600_000);
    for (const f of files) utimesSync(join(run, f), old, old);
  };
  return { statuses, quiet };
}

test("a resumed run counts each job once, by its latest attempt; one not restarted yet is waiting", () => {
  const { statuses, quiet } = resumed(
    ["dead", "pending", "kept", "old"],
    ["again", "new"],
    start("dead", "k1"),
    start("pending", "k2"),
    start("kept", "k3"),
    start("again", "k1"),
    start("kept", "k3"),
    done("kept", "k3"),
    // Its prompt changed on the resume, so it came back under another key.
    { ...start("old", "k4"), label: "critic" },
    { ...start("new", "k5"), label: "critic" },
    // Noted by the resume, with no agent behind it.
    { type: "started", key: "k6", agentId: "ghost" },
  );
  quiet("agent-dead.jsonl", "agent-pending.jsonl");
  expect(statuses()).toEqual({ pending: "waiting", again: "running", kept: "done", new: "running" });
  quiet("agent-again.jsonl", "agent-new.jsonl", "agent-kept.jsonl", "journal.jsonl");
  expect(statuses()).toEqual({ pending: "stalled", again: "stalled", kept: "done", new: "stalled" });
});

test("the same prompt run several times at once stays several jobs, also across a resume", () => {
  const { statuses } = resumed(
    ["a", "b", "c"],
    ["d"],
    start("a", "k"),
    start("b", "k"),
    start("c", "k"),
    done("a", "k"),
    start("d", "k"),
  );
  expect(statuses()).toEqual({ a: "done", c: "running", d: "running" });
});

test("a poll has only going runs, running agents before waiting ones and finished ones just counted", () => {
  const { projects, run } = session();
  writeFileSync(
    join(run, "journal.jsonl"),
    jsonl(
      { ...start("finished", "k1"), phase: "Scout" },
      { ...start("quiet", "k2"), phase: "Audit" },
      { ...start("busy", "k3"), phase: "Gate" },
      done("finished", "k1"),
    ),
  );
  for (const id of ["finished", "quiet", "busy"]) writeFileSync(join(run, `agent-${id}.jsonl`), "{}\n");
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(join(run, "agent-quiet.jsonl"), old, old);
  const [polled] = readSessionWork(projects, "s1").workflows;
  expect(polled).toMatchObject({ done: 1, phase: "Gate" });
  expect(polled?.agents.map((a) => a.id)).toEqual(["busy", "quiet"]);
  expect(readFinishedAgents(projects, "s1", "wf_abc-123")).toEqual([
    { id: "finished", label: "finished", phase: "Scout", status: "done", result: "ok" },
  ]);
  expect(readFinishedAgents(projects, "s1", "../wf_abc-123")).toEqual([]);
  writeFileSync(join(projects, "-some-space", "s1.jsonl"), transcript(notice("completed")));
  expect(readSessionWork(projects, "s1").workflows).toEqual([]);
});

test("the phase is that of the newest unfinished agent, else the last", () => {
  expect(
    currentPhase([
      { phase: "Scout", status: "done" },
      { phase: "Audit", status: "running" },
      { phase: "Gate", status: "done" },
    ]),
  ).toBe("Audit");
  expect(
    currentPhase([
      { phase: "Scout", status: "done" },
      { phase: "Gate", status: "done" },
    ]),
  ).toBe("Gate");
  expect(currentPhase([])).toBeUndefined();
});
