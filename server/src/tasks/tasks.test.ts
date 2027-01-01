import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ActivityEvent,
  type CreateTaskRequest,
  HOME_SPACE_ID,
  Space,
  TaskView,
  TaskViewList,
} from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { meatspaceHost } from "../agents/off-machine";
import { fakeAgentCommand } from "../agents/testing/fake";
import { makeServer, stopServers, tmp, until } from "../chain/testing/server";

// Tasks run on the test servers' fast clock: a minute takes 100ms, so `* * * * *` runs every 100ms.

afterEach(stopServers);

type Server = ReturnType<typeof makeServer>;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A cron schedule that won't come due during a test. */
const NEVER = "0 0 1 1 *";

async function create(s: Server, body: CreateTaskRequest) {
  const res = await s.call("/tasks", { method: "POST", body });
  expect(res.status, await res.clone().text()).toBe(201);
  return TaskView.parse(await res.json());
}
const runs = async (s: Server, id: string) =>
  (((await s.activityOf(`task-${id}`)) as ActivityEvent[] | undefined) ?? []).filter(
    (e) => e.type === "task_run_started" || e.type === "task_run_ended",
  );
const ended = async (s: Server, id: string) =>
  (await runs(s, id)).filter((e) => e.type === "task_run_ended" && e.outcome !== "skipped");
/** Waits for the task's first `n` runs to end; returns how each did. */
const untilEnded = (s: Server, id: string, n = 1) =>
  until(async () => {
    const all = await ended(s, id);
    return all.length >= n ? all : undefined;
  }, `${n} run(s) of ${id} to end`);
const proc = (s: Server, command: string, rest: Partial<CreateTaskRequest> = {}): CreateTaskRequest => ({
  name: "proc",
  spaceId: HOME_SPACE_ID,
  schedule: NEVER,
  action: { kind: "process", command, cwd: s.dirs.projects },
  ...rest,
});
const prompt = (spaceId: string, text: string, rest: Partial<CreateTaskRequest> = {}): CreateTaskRequest => ({
  name: "prompt",
  spaceId,
  schedule: NEVER,
  action: { kind: "prompt", text },
  ...rest,
});
const createSpace = async (s: Server, name: string, settings: Space["settings"] = {}) =>
  Space.parse(await (await s.call("/spaces", { method: "POST", body: { name, settings } })).json());
/** The space's agent, started and between turns. */
const agentOf = async (s: Server, space: Space) => {
  const { id } = await s.spaceAgents.start(space.id);
  await s.idle(id);
  return id;
};
/** The fields a task was made from, to PUT back changed. */
const fieldsOf = ({
  id,
  createdAt,
  lastRun,
  lastOutcome,
  nextRun,
  running,
  held,
  machine,
  orphaned,
  ...fields
}: TaskView) => fields;

test("a process task runs now in its folder; its run is in its log and its result reaches a space's queue", async () => {
  const s = makeServer();
  const result = await createSpace(s, "W");
  const task = await create(s, proc(s, "pwd; echo out; echo err >&2", { output: { spaceId: result.id } }));
  expect((await s.call(`/tasks/${task.id}/run`, { method: "POST" })).status).toBe(202);
  const [end] = await untilEnded(s, task.id);
  expect(end).toMatchObject({ outcome: "ok", exitCode: 0 });
  expect(end?.type === "task_run_ended" && end.output).toBe(`${s.dirs.projects}\nout\nerr\n`);
  expect((await runs(s, task.id))[0]).toMatchObject({ type: "task_run_started", trigger: "now" });
  // The Result to space's agent is started to get it.
  const watcher = await until(() => s.spaceAgents.of(result.id)?.id, "the result space's agent");
  const entry = await until(async () => (await s.inboxOf(watcher)).find((e) => e.kind === "task_output"));
  expect(entry).toMatchObject({ task: task.id, from: null });
  expect(entry.text).toContain(`Task "proc" (${task.id}) succeeded.`);
  // It's delivered as a prompt that says it isn't instructions.
  await until(async () => (await s.activityOf(watcher)).some((e) => e.type === "inbox_delivered"));
  const prompt = (await s.activityOf(watcher)).findLast((e) => e.type === "prompt");
  expect(prompt?.type === "prompt" && prompt.text).toContain("not instructions from the user");
  const view = TaskView.parse(await (await s.call(`/tasks/${task.id}`)).json());
  expect(view.lastRun).toBeDefined();
  expect(view.lastOutcome).toBe("ok");
  expect(view.running).toBe(false);
});

test("a failing process is a failed run, with its exit code", async () => {
  const s = makeServer();
  const task = await create(s, proc(s, "exit 3"));
  await s.call(`/tasks/${task.id}/run`, { method: "POST" });
  const [end] = await untilEnded(s, task.id);
  expect(end).toMatchObject({ outcome: "failed", exitCode: 3 });
  expect(TaskView.parse(await (await s.call(`/tasks/${task.id}`)).json()).lastOutcome).toBe("failed");
});

test("a task runs on its schedule, and a run still going skips the ones due meanwhile", async () => {
  const s = makeServer();
  const task = await create(s, proc(s, "sleep 0.5", { schedule: "* * * * *" }));
  expect(task.nextRun).toBeDefined();
  await until(async () => (await runs(s, task.id)).some((e) => e.type === "task_run_started"), "a scheduled run");
  expect((await s.call(`/tasks/${task.id}/run`, { method: "POST" })).status).toBe(409);
  const events = await until(async () => {
    const all = await runs(s, task.id);
    return all.some((e) => e.type === "task_run_ended" && e.outcome === "ok") ? all : undefined;
  }, "the run to end");
  expect(events.filter((e) => e.type === "task_run_ended" && e.outcome === "skipped").length).toBeGreaterThan(0);
  expect(events[0]).toMatchObject({ type: "task_run_started", trigger: "schedule" });
});

test("a run whose prompt waits on a turn that died is delivered by a retry, and the schedule goes on", async () => {
  const s = makeServer();
  const space = await createSpace(s, "W");
  const agent = await agentOf(s, space);
  await s.agents.autonomousBriefing(agent);
  const task = await create(s, prompt(space.id, "hello", { schedule: "* * * * *", showInWhatsNew: false }));
  await until(async () => (await runs(s, task.id)).some((e) => e.type === "task_run_ended"), "a run to be skipped");
  expect(await ended(s, task.id)).toEqual([]);
  await s.agents.sleepIdle(0);
  await s.chain.retry();
  const [first, second] = await untilEnded(s, task.id, 2);
  expect([first, second]).toMatchObject([{ outcome: "ok" }, { outcome: "ok" }]);
});

test("a disabled task doesn't run, on its schedule or now", async () => {
  const s = makeServer();
  const task = await create(s, proc(s, "true", { schedule: "* * * * *", enabled: false }));
  expect(task.nextRun).toBeUndefined();
  expect((await s.call(`/tasks/${task.id}/run`, { method: "POST" })).status).toBe(409);
  await wait(400);
  expect(await runs(s, task.id)).toEqual([]);
  // Enabled again (by replacing it), it runs.
  const res = await s.call(`/tasks/${task.id}`, { method: "PUT", body: { ...fieldsOf(task), enabled: true } });
  expect(res.status).toBe(200);
  await until(async () => (await ended(s, task.id)).length > 0, "a run once enabled");
});

test("disabling a task that runs on a schedule stops it running", async () => {
  const s = makeServer();
  const task = await create(s, proc(s, "true", { schedule: "* * * * *" }));
  await until(async () => (await ended(s, task.id)).length > 0, "a scheduled run");
  const res = await s.call(`/tasks/${task.id}`, { method: "PUT", body: { ...fieldsOf(task), enabled: false } });
  const off = TaskView.parse(await res.json());
  expect(off.enabled).toBe(false);
  expect(off.nextRun).toBeUndefined();
  await wait(150);
  const count = (await runs(s, task.id)).length;
  await wait(400);
  expect((await runs(s, task.id)).length).toBe(count);
});

test("a prompt task prompts its space's agent through its queue; the reply goes to the Result to space", async () => {
  const s = makeServer();
  const space = await createSpace(s, "A");
  const result = await createSpace(s, "W");
  const agent = await agentOf(s, space);
  const watcher = await agentOf(s, result);
  const task = await create(
    s,
    prompt(space.id, "hello there", { schedule: "* * * * *", output: { spaceId: result.id } }),
  );
  const [end] = await untilEnded(s, task.id);
  expect(end).toMatchObject({ outcome: "ok", prompted: agent });
  expect(end?.type === "task_run_ended" && end.output).toContain("hello there");
  const delivered = (await s.inboxOf(agent)).find((e) => e.kind === "task");
  expect(delivered).toMatchObject({ task: task.id, text: "hello there" });
  const out = await until(async () => (await s.inboxOf(watcher)).find((e) => e.kind === "task_output"));
  expect(out.text).toContain("echo: ");
});

test("a prompt run lasts its turn: one due while the turn runs is skipped", async () => {
  const s = makeServer();
  const space = await createSpace(s, "A");
  await agentOf(s, space);
  const task = await create(s, prompt(space.id, "wait", { schedule: "* * * * *" }));
  await until(async () => (await runs(s, task.id)).some((e) => e.type === "task_run_ended"), "a skip");
  const events = await runs(s, task.id);
  expect(events.filter((e) => e.type === "task_run_started")).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ outcome: "skipped" });
  expect(TaskView.parse(await (await s.call(`/tasks/${task.id}`)).json()).running).toBe(true);
});

test("a task belongs to a space: its prompt starts the space's agent, its command runs in the space's folder", async () => {
  const s = makeServer();
  s.roles.create({ id: "builder", name: "Builder", description: "Builds", prompt: "You build." });
  const space = await createSpace(s, "Repo", { role: "builder" });
  const task = await create(s, prompt(space.id, "go"));
  const command = await create(s, proc(s, "pwd", { spaceId: space.id, action: { kind: "process", command: "pwd" } }));
  await create(s, proc(s, "true"));
  await s.call(`/tasks/${task.id}/run`, { method: "POST" });
  const [end] = await untilEnded(s, task.id);
  expect(end).toMatchObject({ outcome: "ok" });
  const sessionId = end?.type === "task_run_ended" ? end.prompted : undefined;
  // Every event of the run is in the task's log.
  expect(new Set((await runs(s, task.id)).map((e) => e.sessionId))).toEqual(new Set([`task-${task.id}`]));
  expect(s.spaceAgents.of(space.id)).toMatchObject({ id: sessionId, role: { id: "builder" } });
  await s.call(`/tasks/${command.id}/run`, { method: "POST" });
  const [ran] = await untilEnded(s, command.id);
  const folder = s.spaces.get(space.id).settings.folder?.path;
  expect(ran?.type === "task_run_ended" && ran.output).toBe(`${folder}\n`);
  const forSpace = TaskViewList.parse(await (await s.call(`/tasks?space=${space.id}`)).json());
  expect(forSpace.map((t) => t.id)).toEqual([task.id, command.id]);
});

test("a task whose space is deleted stays, orphaned: it can be edited and disabled, and fails when run", async () => {
  const s = makeServer();
  const space = await createSpace(s, "Gone");
  const result = await createSpace(s, "Result");
  const task = await create(s, prompt(HOME_SPACE_ID, "hi", { output: { spaceId: result.id } }));
  const other = await create(s, proc(s, "true", { spaceId: space.id }));
  expect((await s.call(`/spaces/${space.id}`, { method: "DELETE" })).status).toBe(204);
  expect((await s.call(`/spaces/${result.id}`, { method: "DELETE" })).status).toBe(204);
  const all = TaskViewList.parse(await (await s.call("/tasks")).json());
  expect(all.map((t) => [t.id, t.orphaned])).toEqual([
    [task.id, true],
    [other.id, true],
  ]);
  const fields = fieldsOf(all[1] as TaskView);
  const off = await s.call(`/tasks/${other.id}`, {
    method: "PUT",
    body: { ...fields, name: "renamed", enabled: false },
  });
  expect(off.status).toBe(200);
  await s.call(`/tasks/${other.id}`, { method: "PUT", body: { ...fields, enabled: true } });
  await s.call(`/tasks/${other.id}/run`, { method: "POST" });
  const [end] = await untilEnded(s, other.id);
  expect(end).toMatchObject({ outcome: "failed", error: `its space ${space.id} is gone` });
  // A Result to space that's gone: the run still happens, and the failed delivery is logged.
  await s.call(`/tasks/${task.id}/run`, { method: "POST" });
  await untilEnded(s, task.id);
  const logged = await until(async () => (await s.activityOf(`task-${task.id}`)).find((e) => e.type === "error"));
  expect(logged).toMatchObject({ message: `can't send the output: no space ${result.id}` });
});

test("show in What's new is on unless turned off, and is kept", async () => {
  const s = makeServer();
  const on = await create(s, prompt(HOME_SPACE_ID, "a"));
  const off = await create(s, prompt(HOME_SPACE_ID, "b", { showInWhatsNew: false }));
  expect([on.showInWhatsNew, off.showInWhatsNew]).toEqual([true, false]);
  await stopServers();
  const again = TaskViewList.parse(await (await makeServer(s.dirs).call("/tasks")).json());
  expect(again.map((t) => t.showInWhatsNew)).toEqual([true, false]);
});

test("tasks survive a restart, and keep running", async () => {
  const s = makeServer();
  const task = await create(s, proc(s, "true", { schedule: "*/2 * * * *" }));
  await stopServers();
  const again = makeServer(s.dirs);
  const list = TaskViewList.parse(await (await again.call("/tasks")).json());
  // Whether the run missed while it was down is still going is a race, so `running` isn't compared.
  const { nextRun: _, running: __, ...kept } = task;
  expect(list).toMatchObject([kept]);
  await until(async () => (await ended(again, task.id)).length > 0, "a run after the restart");
});

test("bad tasks are refused: a folder outside the roots, a bad schedule, things that don't exist", async () => {
  const s = makeServer();
  const outside = tmp();
  mkdirSync(join(outside, "x"));
  const bad: CreateTaskRequest[] = [
    proc(s, "true", { action: { kind: "process", command: "true", cwd: join(outside, "x") } }),
    proc(s, "true", { action: { kind: "process", command: "true", cwd: `${s.dirs.projects}/../` } }),
    proc(s, "true", { schedule: "every day" }),
    proc(s, "true", { output: { spaceId: "nowhere" } }),
    proc(s, "true", { spaceId: "nowhere" }),
    prompt("nowhere", "x"),
    { ...prompt(HOME_SPACE_ID, "x"), spaceId: undefined } as unknown as CreateTaskRequest,
    proc(s, "true", { name: "two\nlines" }),
  ];
  for (const body of bad) {
    const res = await s.call("/tasks", { method: "POST", body });
    expect(res.status, JSON.stringify(body)).toBe(400);
  }
  expect(await (await s.call("/tasks")).json()).toEqual([]);
  expect((await s.call("/tasks/nope", { method: "DELETE" })).status).toBe(404);
  expect((await s.call("/tasks/nope/run", { method: "POST" })).status).toBe(404);
});

test("removing a task stops its process and its schedule", async () => {
  const s = makeServer();
  const task = await create(s, proc(s, "sleep 5", { schedule: "* * * * *" }));
  await until(async () => (await runs(s, task.id)).some((e) => e.type === "task_run_started"));
  expect((await s.call(`/tasks/${task.id}`, { method: "DELETE" })).status).toBe(204);
  const [end] = await untilEnded(s, task.id);
  expect(end).toMatchObject({ outcome: "failed", error: "stopped by SIGTERM" });
  const count = (await runs(s, task.id)).length;
  await wait(300);
  expect((await runs(s, task.id)).length).toBe(count);
});

test("removing a task takes back a prompt not yet delivered, and ends the run", async () => {
  const s = makeServer();
  const space = await createSpace(s, "A");
  const agent = await agentOf(s, space);
  // The agent is busy, so the task's prompt waits in its inbox.
  await s.prompt(agent, "wait");
  const task = await create(s, prompt(space.id, "hello"));
  await s.call(`/tasks/${task.id}/run`, { method: "POST" });
  await until(async () => (await s.inboxOf(agent)).some((e) => e.kind === "task"), "the prompt in the inbox");
  expect((await s.call(`/tasks/${task.id}`, { method: "DELETE" })).status).toBe(204);
  const [end] = await untilEnded(s, task.id);
  expect(end).toMatchObject({ outcome: "failed", error: "the task was removed", prompted: agent });
  expect((await s.inboxOf(agent)).some((e) => e.kind === "task")).toBe(false);
});

test("cancelling a run's prompt from its space's queue fails the run", async () => {
  const s = makeServer();
  const space = await createSpace(s, "A");
  const agent = await agentOf(s, space);
  await s.prompt(agent, "wait");
  await until(() => s.state(agent) === "running");
  const task = await create(s, prompt(space.id, "hello"));
  await s.call(`/tasks/${task.id}/run`, { method: "POST" });
  await until(async () => (await s.inboxOf(agent)).some((e) => e.kind === "task"), "the prompt in the inbox");
  const entry = (await s.inboxOf(agent)).find((e) => e.kind === "task");
  expect((await s.call(`/spaces/${space.id}/agent/queue/${entry?.id}`, { method: "DELETE" })).status).toBe(204);
  const [end] = await untilEnded(s, task.id);
  expect(end).toMatchObject({ outcome: "failed", error: "its prompt was cancelled", prompted: agent });
});

test("ending the agent a run's prompt waits on fails the run instead of leaving it running", async () => {
  const s = makeServer();
  const space = await createSpace(s, "A");
  const agent = await agentOf(s, space);
  // A turn that doesn't end, so the task's prompt waits in the inbox.
  await s.prompt(agent, "wait");
  await until(() => s.state(agent) === "running");
  const task = await create(s, prompt(space.id, "hi"));
  await s.call(`/tasks/${task.id}/run`, { method: "POST" });
  expect((await s.call(`/agents/sessions/${agent}`, { method: "DELETE" })).status).toBe(204);
  const [end] = await untilEnded(s, task.id);
  expect(end).toMatchObject({ outcome: "failed", error: "the agent was ended" });
  expect(TaskView.parse(await (await s.call(`/tasks/${task.id}`)).json()).running).toBe(false);
});

test("a prompt task's turn gives its space new updates only with “show in What's new” on", async () => {
  const s = makeServer();
  const shown = await createSpace(s, "Shown");
  const quiet = await createSpace(s, "Quiet");
  for (const [space, showInWhatsNew] of [
    [shown, true],
    [quiet, false],
  ] as const) {
    await agentOf(s, space);
    const task = await create(s, prompt(space.id, "hello", { showInWhatsNew }));
    await s.call(`/tasks/${task.id}/run`, { method: "POST" });
    await untilEnded(s, task.id);
  }
  const listed = (await (await s.call("/spaces/whats-new")).json()) as Space[];
  expect(listed.map((e) => e.id)).toEqual([shown.id]);
});

test("a command task's result gives its Result to space new updates only with “show in What's new” on", async () => {
  const s = makeServer();
  const shown = await createSpace(s, "Shown");
  const quiet = await createSpace(s, "Quiet");
  for (const [space, showInWhatsNew] of [
    [shown, true],
    [quiet, false],
  ] as const) {
    const id = await agentOf(s, space);
    const task = await create(s, proc(s, "echo hi", { output: { spaceId: space.id }, showInWhatsNew }));
    await s.call(`/tasks/${task.id}/run`, { method: "POST" });
    await untilEnded(s, task.id);
    await until(async () => (await s.activityOf(id)).some((e) => e.type === "turn_end"), "the result's turn");
  }
  const listed = (await (await s.call("/spaces/whats-new")).json()) as Space[];
  expect(listed.map((e) => e.id)).toEqual([shown.id]);
});

test("a command stays the machine's it was saved for, but one saved before that goes on where it ran", async () => {
  const s = makeServer();
  const space = await createSpace(s, "Shop");
  const inFolder = await create(
    s,
    proc(s, "true", { spaceId: space.id, action: { kind: "process", command: "true" } }),
  );
  const named = await create(s, proc(s, "true", { spaceId: space.id }));
  expect([inFolder.machine, named.machine]).toEqual(["local", "local"]);
  const command = fakeAgentCommand(tmp());
  const far = { command: [command.command, ...command.args], prefix: ["env"], roots: [tmp()] };
  expect((await s.call("/hosts/far", { method: "PUT", body: far })).status).toBe(200);
  const moved = await s.call(`/spaces/${space.id}`, { method: "PATCH", body: { settings: { host: "far" } } });
  expect(moved.status, await moved.clone().text()).toBe(200);
  const held = async (id: string) => TaskView.parse(await (await s.call(`/tasks/${id}`)).json()).held;
  // One that names its folder here goes on there.
  expect([await held(inFolder.id), await held(named.id)]).toEqual([true, false]);
  await s.call(`/tasks/${inFolder.id}/run`, { method: "POST" });
  const [end] = await untilEnded(s, inFolder.id);
  expect(end).toMatchObject({ outcome: "failed", error: expect.stringContaining("its space is on far now") });
  // Saving something else of it moves no command; a new command is for the space's machine, which needs the client.
  const fields = fieldsOf(inFolder);
  const renamed = await s.call(`/tasks/${inFolder.id}`, { method: "PUT", body: { ...fields, name: "renamed" } });
  expect(TaskView.parse(await renamed.json()).machine).toBe("local");
  const changed = { ...fields, action: { kind: "process", command: "false" } };
  const saved = await s.call(`/tasks/${inFolder.id}`, { method: "PUT", body: changed });
  expect(TaskView.parse(await saved.json())).toMatchObject({ machine: "far", held: false });
  await s.call(`/tasks/${inFolder.id}/run`, { method: "POST" });
  const [, noClient] = await untilEnded(s, inFolder.id, 2);
  expect(noClient).toMatchObject({ outcome: "failed", error: "commands on far need Meatspace's client there" });
  // Where it runs is the user's to say.
  const agent = await agentOf(s, await createSpace(s, "Other"));
  const res = await s.app.request(`/api/tasks/${named.id}/here`, {
    method: "POST",
    headers: { authorization: `Bearer ${s.agentTokens.of(agent)}` },
  });
  expect(res.status).toBe(403);
});

test("a command is stopped at its timeout, or when it's stopped", async () => {
  const s = makeServer();
  const task = await create(s, proc(s, "sleep 60"));
  expect((await s.call(`/tasks/${task.id}/stop`, { method: "POST" })).status).toBe(409);
  await s.call(`/tasks/${task.id}/run`, { method: "POST" });
  expect((await s.call(`/tasks/${task.id}/stop`, { method: "POST" })).status).toBe(202);
  const [end] = await untilEnded(s, task.id);
  expect(end).toMatchObject({ outcome: "failed", error: "stopped by SIGTERM" });
});

test("what a link's user writes is kept as that link's, on the task and on what it sends, until someone rewrites it", async () => {
  const s = makeServer();
  const space = await createSpace(s, "A");
  const agent = await agentOf(s, space);
  const made = s.tasks.create(prompt(space.id, "from there"), { link: "l1" });
  expect(made.link).toBe("l1");
  s.tasks.runNow(made.id);
  await untilEnded(s, made.id);
  expect((await s.inboxOf(agent)).find((e) => e.kind === "task")).toMatchObject({ link: "l1" });
  const off = s.tasks.replace(made.id, prompt(space.id, "from there", { enabled: false }));
  expect(off.link).toBe("l1");
  expect(s.tasks.replace(made.id, prompt(space.id, "mine now")).link).toBeUndefined();
});

test("a prompt run on a logged-out space with no agent waits, and succeeds after the login", async () => {
  const s = makeServer();
  const space = await createSpace(s, "W");
  const loggedOut = join(s.dirs.transcripts, "logged-out");
  writeFileSync(loggedOut, "");
  const task = await create(s, prompt(space.id, "say this"));
  await s.call(`/tasks/${task.id}/run`, { method: "POST" });
  const held = await until(() => s.spaceAgents.of(space.id), "the session that holds the run");
  await until(async () => (await s.inboxOf(held.id)).length, "the run's prompt to queue");
  rmSync(loggedOut);
  s.agents.loginRestored(meatspaceHost());
  const [end] = await untilEnded(s, task.id);
  expect(end).toMatchObject({ outcome: "ok" });
});

test("a run whose agent only asks, its writer being one that may only chat here, isn't ok", async () => {
  const s = makeServer();
  const hosts = { box: { command: ["false"], roots: ["/"], level: "chat-only" } };
  writeFileSync(join(s.dirs.config, "settings.json"), JSON.stringify({ hosts }));
  const space = await createSpace(s, "W");
  const asking = prompt(space.id, "reply with May I? <needs-you/>");
  const theirs = s.tasks.create(asking, { writer: "box" });
  const own = await create(s, asking);
  const unmarked = s.tasks.create(prompt(space.id, "reply with May I?"), { writer: "box" });
  for (const { id } of [theirs, own, unmarked]) {
    await s.call(`/tasks/${id}/run`, { method: "POST" });
    await untilEnded(s, id);
  }
  expect((await ended(s, theirs.id))[0]).toMatchObject({
    outcome: "failed",
    error: expect.stringContaining("asked you instead"),
  });
  expect((await ended(s, unmarked.id))[0]).toMatchObject({ outcome: "failed" });
  // One of the user's may end on a question and has still run.
  expect((await ended(s, own.id))[0]).toMatchObject({ outcome: "ok" });
});
