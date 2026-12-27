import { ACTIVITY_VERSION, type ActivityEvent, type ActivityPayload } from "@meatspace/shared";
import { expect, test } from "vitest";
import { notifiedTaskIds } from "./async-tasks";
import { turnCutOffByRestart } from "./history";
import { ConflictError } from "./manager";
import { lostTasks, lostWork, RESUME_PROMPT, resumeAfterTurn, resumePrompt, resumeTurns } from "./resume";

const log = (...payloads: ActivityPayload[]): ActivityEvent[] =>
  payloads.map((p, i) => ({ v: ACTIVITY_VERSION, sessionId: "s", seq: i + 1, pos: i + 1, ts: "", ...p }));

const logs: Record<string, ActivityEvent[]> = {
  cut: log({ type: "prompt", text: "x" }, { type: "message", role: "agent", text: "..." }),
  done: log({ type: "prompt", text: "x" }, { type: "turn_end", stopReason: "end_turn" }),
  stopped: log({ type: "prompt", text: "x" }, { type: "turn_end", stopReason: "cancelled" }),
  crashed: log({ type: "prompt", text: "x" }, { type: "session_crashed", reason: "r" }),
  killedByStop: log(
    { type: "prompt", text: "x" },
    { type: "server_stopping" },
    { type: "session_crashed", reason: "r" },
  ),
  again: log(
    { type: "prompt", text: "x" },
    { type: "turn_end", stopReason: "end_turn" },
    { type: "prompt", text: "y" },
  ),
  failed: log({ type: "prompt", text: "x" }, { type: "turn_over" }),
  failedByStop: log(
    { type: "prompt", text: "x" },
    { type: "server_stopping" },
    { type: "error", message: "agent process exited" },
    { type: "turn_over" },
  ),
  cutInRetry: log(
    { type: "prompt", text: "x" },
    { type: "turn_over" },
    { type: "turn_retry", fromUser: true, update: true },
    { type: "server_stopping" },
  ),
  // The turn over is one Claude Code started on load, before the cut-off one was resumed.
  cutBeforeOwn: log(
    { type: "prompt", text: "x" },
    { type: "server_stopping" },
    { type: "session_loaded" },
    { type: "own_turn" },
    { type: "turn_over" },
  ),
  failedAfterOwn: log({ type: "own_turn" }, { type: "prompt", text: "x" }, { type: "turn_over" }),
  none: [],
};

test("only sessions whose last turn never ended are lost; a user's stop, a crash and a failed turn aren't", () => {
  expect(Object.keys(logs).filter((id) => turnCutOffByRestart(logs[id] ?? []))).toEqual([
    "cut",
    "killedByStop",
    "again",
    "failedByStop",
    "cutInRetry",
    "cutBeforeOwn",
  ]);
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

const task = (
  taskId: string,
  state: "running" | "completed" | "stopped" | "lost",
  description?: string,
): ActivityPayload => ({
  type: "background_task",
  taskId,
  state,
  taskType: "shell",
  description,
});

test("background work that started and never ended is lost, unless the session slept since", () => {
  expect(lostTasks(log(task("a", "running", "gh run watch"), task("b", "running"), task("b", "completed")))).toEqual([
    { taskId: "a", taskType: "shell", description: "gh run watch" },
  ]);
  expect(lostTasks(log(task("a", "running"), { type: "session_slept" }))).toEqual([]);
  expect(lostTasks(log(task("a", "running"), task("a", "lost")))).toEqual([]);
});

test("background work the agent reported killed while the server was stopping is lost; before that it's just ended", () => {
  const killed = lostTasks(
    log(
      task("a", "running", "wait"),
      task("b", "running"),
      task("b", "completed"),
      { type: "server_stopping" },
      task("a", "stopped"),
    ),
  );
  expect(killed).toEqual([{ taskId: "a", taskType: "shell", description: "wait" }]);
  // The restart's mark ends it, and a stop before a load is forgotten.
  expect(lostTasks(log({ type: "server_stopping" }, task("a", "running"), task("a", "lost")))).toEqual([]);
  expect(
    lostTasks(
      log(task("a", "running"), { type: "server_stopping" }, { type: "session_loaded" }, task("a", "completed")),
    ),
  ).toEqual([]);
});

test("a background subagent killed by a restart is lost, and the prompt names it", () => {
  const events = log(
    { type: "background_task", taskId: "a1", state: "running", taskType: "subagent", description: "Review it" },
    { type: "background_task", taskId: "a2", state: "running", taskType: "subagent", description: "Done one" },
    task("a2", "completed"),
  );
  const lost = lostTasks(events);
  expect(lost).toEqual([{ taskId: "a1", taskType: "subagent", description: "Review it" }]);
  expect(resumePrompt(false, lost)).toContain("- subagent: Review it");
});

test("the resume prompt names the cut-off turn and each lost task", () => {
  expect(resumePrompt(true, [])).toBe(RESUME_PROMPT);
  const both = resumePrompt(true, [{ taskId: "a", taskType: "shell", description: "gh run watch" }]);
  expect(both).toContain(RESUME_PROMPT);
  expect(both).toContain("- shell: gh run watch");
  expect(resumePrompt(false, [{ taskId: "a" }])).toMatch(/^A Meatspace restart killed your background work.*\n- a\n/s);
});

test("an autonomous turn (a subagent's report) a restart cut off is resumed like a cut-off prompt", () => {
  const lost = lostTasks(
    log({ type: "background_task", taskId: "t1", state: "running", taskType: "turn" }, { type: "server_stopping" }),
  );
  expect(lost).toEqual([{ taskId: "t1", taskType: "turn", description: undefined }]);
  expect(resumePrompt(false, lost)).toBe(RESUME_PROMPT);
  // One that ended before the stop isn't lost.
  expect(
    lostTasks(
      log({ type: "background_task", taskId: "t1", state: "running", taskType: "turn" }, task("t1", "completed")),
    ),
  ).toEqual([]);
});

test("a resume that meets a running turn waits for its end, and again if another turn runs", async () => {
  const listeners: ((e: { type: string; id: string }) => void)[] = [];
  const sent: string[] = [];
  let busy = 1;
  const { defer } = resumeAfterTurn(
    { on: (l) => (listeners.push(l as never), () => {}), get: () => undefined },
    async (id, text) => {
      if (busy-- > 0) throw new ConflictError("session is running");
      sent.push(`${id}:${text}`);
    },
    () => sent.push("error"),
  );
  defer("a", "t", new ConflictError("session is running"));
  listeners[0]?.({ type: "turn_end", id: "b" });
  expect(sent).toEqual([]);
  listeners[0]?.({ type: "turn_end", id: "a" });
  await Promise.resolve();
  await Promise.resolve();
  listeners[0]?.({ type: "turn_end", id: "a" });
  await Promise.resolve();
  await Promise.resolve();
  expect(sent).toEqual(["a:t"]);
});

test("a crash doesn't clear lost tasks: systemd's stop can log the agent's exit before server_stopping", () => {
  expect(lostTasks(log(task("a", "running"), { type: "session_crashed", reason: "agent connection closed" }))).toEqual([
    { taskId: "a", taskType: "shell", description: undefined },
  ]);
});

test("a shell the adapter reported stopped 14 s before a deploy's restart is still lost (2026-12-13, task 383)", () => {
  const replay = log(
    { type: "prompt", text: "deploy" },
    task("bhgfo7ld9", "running", "Wait for deploy"),
    { type: "turn_end", stopReason: "end_turn" },
    task("bhgfo7ld9", "stopped"),
    { type: "server_stopping" },
    { type: "server_stopping" },
  );
  const lost = lostTasks(replay);
  expect(lost).toEqual([{ taskId: "bhgfo7ld9", taskType: "shell", description: "Wait for deploy" }]);
  expect(resumePrompt(false, lost)).toContain("- shell: Wait for deploy");
  // The restart's mark ends it, so it's said once.
  expect(lostTasks([...replay, ...log(task("bhgfo7ld9", "lost"))])).toEqual([]);
});

test("a stopped shell isn't lost when Claude Code wrote a notice for it, or the user stopped it", () => {
  const events = log(task("a", "running"), task("a", "stopped"), { type: "server_stopping" });
  expect(lostTasks(events, (id) => id === "a")).toEqual([]);
  const byUser = log(
    task("a", "running"),
    { type: "background_task", taskId: "a", state: "stopped", byUser: true },
    { type: "server_stopping" },
  );
  expect(lostTasks(byUser)).toEqual([]);
});

test("the notices Claude Code wrote for ended tasks, not its load-time one for work a restart killed", () => {
  const notice = (id: string, status: string, summary = "done") =>
    `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`;
  const text = [
    notice("a", "completed"),
    notice("b", "killed"),
    notice("c", "stopped", "Background shell command didn't finish before the previous session ended"),
  ].join("\n");
  expect([...notifiedTaskIds(text)]).toEqual(["a", "b"]);
});

test("work the transcript says ended is closed, not lost, and a stop it has no notice of is lost", () => {
  const events = log(
    task("sub", "running", "Review"),
    task("shell", "running", "build"),
    task("gone", "running", "watch"),
    task("gone", "stopped"),
    task("stopped", "running", "serve"),
    task("stopped", "stopped"),
  );
  const { lost, ended } = lostWork(events, { ended: ["sub", "other"], notified: ["stopped"] });
  expect(lost.map((t) => t.taskId)).toEqual(["shell", "gone"]);
  expect(ended.map((t) => t.taskId)).toEqual(["sub"]);
});

test("a wakeup that a restart lost is told of, once", () => {
  const at = "2026-01-01T12:10:00.000Z";
  const set: ActivityPayload = { type: "wakeup_set", at };
  const nothing = { ended: [], notified: [] };
  const timed = (...payloads: ActivityPayload[]) =>
    log(...payloads).map((e) => ({ ...e, ts: "2026-01-01T12:00:00.000Z" }));
  expect(lostWork(timed(set, { type: "server_stopping" }), nothing).wakeup).toBe(at);
  expect(lostWork(timed(set, { ...set, lost: true }), nothing).wakeup).toBeUndefined();
  expect(resumePrompt(false, [], at)).toMatch(new RegExp(`^A Meatspace restart lost the wakeup .* ${at}`));
  expect(resumePrompt(true, [], at).startsWith(RESUME_PROMPT)).toBe(true);
});
