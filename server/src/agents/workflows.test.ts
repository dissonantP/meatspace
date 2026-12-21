import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readSessionWork, scanRuns } from "./workflows";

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
  const { workflows, subagents } = readSessionWork(projects, "s1");
  expect(subagents).toEqual([]);
  expect(workflows).toEqual([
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
  expect(readSessionWork(projects, "s1").workflows[0]).toMatchObject({
    status: "stalled",
    agents: [{ status: "done", result: "fine" }, { status: "stalled" }],
  });
  writeFileSync(
    join(run, "journal.jsonl"),
    jsonl({ type: "started", agentId: "a1" }, { type: "result", agentId: "a1" }),
  );
  expect(readSessionWork(projects, "s1").workflows[0]?.status).toBe("running");
});

test("plain subagents are listed with their description and whether they finished; none without a session folder", () => {
  const { projects, subagents } = session();
  writeFileSync(join(subagents, "agent-aaa.jsonl"), "{}\n");
  writeFileSync(join(subagents, "agent-aaa.meta.json"), JSON.stringify({ description: "Research it", finished: true }));
  writeFileSync(join(subagents, "agent-bbb.jsonl"), "{}\n");
  writeFileSync(join(subagents, "agent-bbb.meta.json"), JSON.stringify({ description: "Still going" }));
  const { subagents: runs } = readSessionWork(projects, "s1");
  expect(runs).toEqual([
    { id: "bbb", description: "Still going", status: "running" },
    { id: "aaa", description: "Research it", status: "done" },
  ]);
  expect(readSessionWork(projects, "other")).toEqual({ workflows: [], subagents: [] });
});

test("a run is done once the transcript has its completion notice, and stopped if it failed", () => {
  const { projects, run } = session();
  writeFileSync(join(run, "journal.jsonl"), jsonl({ type: "started", agentId: "a1", label: "one" }));
  writeFileSync(join(run, "agent-a1.jsonl"), "{}\n");
  const file = join(projects, "-some-space", "s1.jsonl");
  writeFileSync(file, transcript());
  expect(readSessionWork(projects, "s1").workflows[0]?.status).toBe("running");
  // Between phases every started agent is done, yet the run isn't until the notice comes (read as the file grows).
  writeFileSync(
    join(run, "journal.jsonl"),
    jsonl({ type: "started", agentId: "a1" }, { type: "result", agentId: "a1" }),
  );
  expect(readSessionWork(projects, "s1").workflows[0]?.status).toBe("running");
  writeFileSync(file, transcript(notice("completed")));
  expect(readSessionWork(projects, "s1").workflows[0]?.status).toBe("done");
  writeFileSync(file, transcript(notice("failed")));
  expect(readSessionWork(projects, "s1").workflows[0]?.status).toBe("stopped");
});

test("a notice for another task doesn't end a run, and a task id is matched whole", () => {
  const runs = new Map();
  scanRuns(`${launch}${notice("completed").replace("<task-id>w1<", "<task-id>w10<")}`, runs);
  expect(runs.get("wf_abc-123")).toEqual({ taskId: "w1", name: "Find and gate bets" });
});
