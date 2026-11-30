import { ACTIVITY_VERSION, type ActivityEvent, type ActivityPayload } from "@meatspace/shared";
import { expect, test } from "vitest";
import { lostTasks, lostTurns, RESUME_PROMPT, resumePrompt, resumeTurns } from "./resume";

const log = (...payloads: ActivityPayload[]): ActivityEvent[] =>
  payloads.map((p, i) => ({ v: ACTIVITY_VERSION, sessionId: "s", seq: i + 1, pos: i + 1, ts: "", ...p }));

const logs: Record<string, ActivityEvent[]> = {
  cut: log({ type: "prompt", text: "x" }, { type: "message", role: "agent", text: "..." }),
  done: log({ type: "prompt", text: "x" }, { type: "turn_end", stopReason: "end_turn" }),
  stopped: log({ type: "prompt", text: "x" }, { type: "turn_end", stopReason: "cancelled" }),
  crashed: log({ type: "prompt", text: "x" }, { type: "session_crashed", reason: "r" }),
  again: log(
    { type: "prompt", text: "x" },
    { type: "turn_end", stopReason: "end_turn" },
    { type: "prompt", text: "y" },
  ),
  none: [],
};

test("only sessions whose last turn never ended are lost; a user's stop and a crash aren't", () => {
  expect(lostTurns(Object.keys(logs), (id) => logs[id] ?? [])).toEqual(["cut", "again"]);
});

test("resumes go one at a time with a pause between, and a failure doesn't stop the rest", async () => {
  const calls: string[] = [];
  const errors: string[] = [];
  await resumeTurns(
    new Map([
      ["a", RESUME_PROMPT],
      ["b", RESUME_PROMPT],
      ["c", RESUME_PROMPT],
    ]),
    async (id, text) => {
      calls.push(`${id}:${text === RESUME_PROMPT}`);
      if (id === "b") throw new Error("busy");
    },
    5,
    async (ms) => void calls.push(`sleep ${ms}`),
    (id) => errors.push(id),
  );
  expect(calls).toEqual(["a:true", "sleep 5", "b:true", "sleep 5", "c:true"]);
  expect(errors).toEqual(["b"]);
});

const task = (taskId: string, state: "running" | "completed" | "lost", description?: string): ActivityPayload => ({
  type: "background_task",
  taskId,
  state,
  taskType: "shell",
  description,
});

test("background work that started and never ended is lost, unless the session slept or crashed since", () => {
  expect(lostTasks(log(task("a", "running", "gh run watch"), task("b", "running"), task("b", "completed")))).toEqual([
    { taskId: "a", taskType: "shell", description: "gh run watch" },
  ]);
  expect(lostTasks(log(task("a", "running"), { type: "session_slept" }))).toEqual([]);
  expect(lostTasks(log(task("a", "running"), task("a", "lost")))).toEqual([]);
});

test("the resume prompt names the cut-off turn and each lost task", () => {
  expect(resumePrompt(true, [])).toBe(RESUME_PROMPT);
  const both = resumePrompt(true, [{ taskId: "a", taskType: "shell", description: "gh run watch" }]);
  expect(both).toContain(RESUME_PROMPT);
  expect(both).toContain("- shell: gh run watch");
  expect(resumePrompt(false, [{ taskId: "a" }])).toMatch(/^A Meatspace restart killed your background work.*\n- a\n/s);
});
