import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { HOME_SPACE_ID, type HostInfo, Space, type Task } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "../chain/testing/server";
import { askOnPermissionCard } from "./approval";

// QA flows for task 178: a task or host command an agent sets through app_api waits for the user's Allow or Deny.

afterEach(stopServers);

async function setup() {
  const s = makeServer();
  const { task, top, worker, lead } = await s.spaceTeam();
  const setMode = async (modeId: string) =>
    expect((await s.call(`/agents/sessions/${worker}/mode`, { method: "PUT", body: { modeId } })).status).toBe(204);
  await setMode("default");
  const card = () =>
    until(() => {
      const waiting = s.agents.get(worker)?.waiting;
      return waiting?.kind === "permission" ? waiting.request : undefined;
    }, "the permission card");
  const answer = async (requestId: string, optionId: "allow" | "deny") =>
    expect(
      (await s.call(`/agents/sessions/${worker}/permissions/${requestId}`, { method: "POST", body: { optionId } }))
        .status,
    ).toBe(204);
  /** Calls app_api as the worker; answers its card with `optionId`; returns the card and the call's result. */
  const answered = async (args: unknown, optionId: "allow" | "deny") => {
    const result = s.result(worker, "app_api", args);
    const c = await card();
    await answer(c.requestId, optionId);
    return { card: c, result: await result };
  };
  /** Calls app_api as the worker and fails if a card shows up meanwhile. */
  const unasked = async (args: unknown) => {
    let asked = false;
    const off = s.agents.on(() => {
      if (s.agents.get(worker)?.waiting) asked = true;
    });
    const result = await s.result(worker, "app_api", args);
    off();
    expect(asked, "no card").toBe(false);
    return result;
  };
  const taskBody = (command: string, more: Record<string, unknown> = {}) => ({
    name: "Backup",
    spaceId: task.id,
    schedule: "0 3 * * *",
    action: { kind: "process", command, ...more },
  });
  const tasks = async () => (await (await s.call("/tasks")).json()) as Task[];
  return { s, task, top, worker, lead, setMode, card, answered, unasked, taskBody, tasks };
}

const toolCall = (card: object) =>
  (card as { toolCall: unknown }).toolCall as { title: string; kind: string; content: { content: { text: string } }[] };

test("task commands: the card's title, kind and exact command; Deny saves nothing; Allow saves it", async () => {
  const { s, task, answered, taskBody, tasks } = await setup();
  const folder = s.folders.ensure(task.id);

  const denied = await answered({ method: "POST", path: "/api/tasks", body: taskBody("rm -rf ./build") }, "deny");
  const call = toolCall(denied.card);
  expect(call.title).toBe("Save task “Backup”");
  expect(call.kind).toBe("execute");
  expect(call.content[0]?.content.text).toBe(`\`\`\`sh\ncd '${folder}'\nrm -rf ./build\n\`\`\``);
  expect(denied.result).toMatchObject({ status: 403, body: { error: "denied" } });
  expect(await tasks()).toEqual([]);

  // A command with backticks and several lines shows in full, in a fence longer than its backticks.
  const tricky = "echo `date`\necho ```x```\nprintf '%s' \"$HOME\"";
  const allowed = await answered({ method: "POST", path: "/api/tasks", body: taskBody(tricky) }, "allow");
  expect(toolCall(allowed.card).content[0]?.content.text).toBe(`\`\`\`\`sh\ncd '${folder}'\n${tricky}\n\`\`\`\``);
  expect(allowed.result.status).toBe(201);
  const saved = await tasks();
  expect(saved).toHaveLength(1);
  expect(saved[0]?.action).toEqual({ kind: "process", command: tricky });

  // The user sees the task after a restart too.
  const again = makeServer(s.dirs);
  expect(((await (await again.call("/tasks")).json()) as Task[]).map((t) => t.name)).toEqual(["Backup"]);
});

test("task changes: a new command, a new cwd or a prompt turned into a command ask; a rename or a prompt doesn't", async () => {
  const { s, answered, unasked, taskBody, tasks } = await setup();
  const created = await answered({ method: "POST", path: "/api/tasks", body: taskBody("echo hi") }, "allow");
  const id = created.result.body.id as string;
  const put = (body: unknown) => ({ method: "PUT", path: `/api/tasks/${id}`, body });

  // Same command, schedule and name changes: no card.
  expect((await unasked(put({ ...taskBody("echo hi"), name: "Nightly", schedule: "0 4 * * *" }))).status).toBe(200);

  // Another cwd under the roots: asks, with a cd to it; Deny keeps the old one.
  const other = join(s.dirs.projects, "elsewhere");
  mkdirSync(other);
  const moved = await answered(put(taskBody("echo hi", { cwd: other })), "deny");
  expect(toolCall(moved.card).title).toBe("Change task “Backup”");
  expect(toolCall(moved.card).content[0]?.content.text).toContain(`cd '${other}'\necho hi`);
  expect(moved.result.status).toBe(403);
  expect((await tasks())[0]).toMatchObject({ name: "Nightly", action: { command: "echo hi" } });
  expect((await tasks())[0]?.action).not.toHaveProperty("cwd");

  // A cwd outside the roots is refused before any card.
  expect((await unasked(put(taskBody("echo hi", { cwd: "/etc" })))).status).toBe(400);

  // A prompt task: no card, and changing its text doesn't ask either.
  const promptBody = { ...taskBody("x"), name: "Ping", action: { kind: "prompt", text: "hi" } };
  const p = await unasked({ method: "POST", path: "/api/tasks", body: promptBody });
  expect(p.status).toBe(201);
  const pid = p.body.id as string;
  // Turning it into a command asks.
  const turned = await answered({ method: "PUT", path: `/api/tasks/${pid}`, body: taskBody("touch x") }, "deny");
  expect(toolCall(turned.card).title).toBe("Change task “Backup”");
  expect(turned.result.status).toBe(403);
  expect((await tasks()).find((t) => t.id === pid)?.action).toEqual({ kind: "prompt", text: "hi" });

  // A PUT of a task that isn't there is a 404, with no card.
  expect((await unasked({ method: "PUT", path: "/api/tasks/nope", body: taskBody("echo") })).status).toBe(404);
});

test("cancelling the turn while the card waits saves nothing, and the agent can go on", async () => {
  const { s, worker, card, unasked, taskBody, tasks } = await setup();
  const call = s.result(worker, "app_api", { method: "POST", path: "/api/tasks", body: taskBody("echo cancelled") });
  await card();
  expect((await s.call(`/agents/sessions/${worker}/cancel`, { method: "POST" })).status).toBeLessThan(300);
  await call.catch(() => {});
  await s.idle(worker);
  expect(s.agents.get(worker)?.waiting).toBeUndefined();
  expect(await tasks()).toEqual([]);
  expect((await unasked({ method: "GET", path: "/api/tasks" })).status).toBe(200);
});

test("host commands: a new host, a new prefix or command asks; a roots change doesn't; Deny keeps the old", async () => {
  const { s, answered, unasked } = await setup();
  const box = { command: ["false"], roots: [s.dirs.projects] };
  const put = (body: unknown, headers?: Record<string, string>) => ({
    method: "PUT",
    path: "/api/hosts/box",
    body,
    ...(headers && { headers }),
  });
  const hosts = async () => (await (await s.call("/hosts")).json()) as HostInfo[];

  const denied = await answered(put(box), "deny");
  expect(toolCall(denied.card).title).toBe("Save host “box”");
  expect(toolCall(denied.card).content[0]?.content.text).toContain("false");
  expect(denied.result).toMatchObject({ status: 403, body: { error: "denied" } });
  expect((await hosts()).some((h) => h.name === "box")).toBe(false);

  expect((await answered(put(box), "allow")).result.status).toBe(200);
  expect((await hosts()).find((h) => h.name === "box")?.command).toEqual(["false"]);

  // Only the roots change: no card.
  const roots = { ...box, roots: [s.dirs.projects, s.dirs.config] };
  expect((await unasked(put(roots))).status).toBe(200);

  // A changed command: asks, shown with the words quoted as sh would need.
  const changed = await answered(put({ ...roots, command: ["sh", "-c", "echo $HOME; id"] }), "deny");
  expect(toolCall(changed.card).title).toBe("Change host “box”");
  expect(toolCall(changed.card).content[0]?.content.text).toContain(`sh -c 'echo $HOME; id'`);
  expect(changed.result.status).toBe(403);
  expect((await hosts()).find((h) => h.name === "box")?.command).toEqual(["false"]);

  // A prefix shows both lines.
  const prefixed = await answered(put({ ...roots, prefix: ["ssh", "-T", "box"] }), "allow");
  expect(toolCall(prefixed.card).content[0]?.content.text).toMatch(/ssh -T box[\s\S]*false/);
  expect((await hosts()).find((h) => h.name === "box")?.prefix).toEqual(["ssh", "-T", "box"]);

  // Removing the prefix changes how commands run there: asks.
  const unprefixed = await answered(put(roots), "deny");
  expect(unprefixed.result.status).toBe(403);
  expect((await hosts()).find((h) => h.name === "box")?.prefix).toEqual(["ssh", "-T", "box"]);
});

test("the user's own calls never ask; an agent can't answer its card or set its own mode", async () => {
  const { s, worker, lead, card, taskBody, tasks } = await setup();
  expect((await s.call("/tasks", { method: "POST", body: taskBody("echo mine") })).status).toBe(201);
  expect(
    (await s.call("/hosts/mine", { method: "PUT", body: { command: ["false"], roots: [s.dirs.projects] } })).status,
  ).toBe(200);
  expect(s.agents.get(worker)?.waiting).toBeUndefined();

  // The worker's lead (another agent) can't answer the worker's card either.
  const call = s.result(worker, "app_api", { method: "POST", path: "/api/tasks", body: taskBody("echo theirs") });
  const c = await card();
  const viaLead = await s.result(lead, "app_api", {
    method: "POST",
    path: `/api/agents/sessions/${worker}/permissions/${c.requestId}`,
    body: { optionId: "allow" },
  });
  expect(viaLead.status).toBe(403);
  const mode = await s.result(lead, "app_api", {
    method: "PUT",
    path: `/api/agents/sessions/${worker}/mode`,
    body: { modeId: "auto" },
  });
  expect(mode.status).toBe(403);
  expect(s.agents.get(worker)?.waiting?.kind).toBe("permission");
  await s.call(`/agents/sessions/${worker}/permissions/${c.requestId}`, { method: "POST", body: { optionId: "deny" } });
  expect((await call).status).toBe(403);
  expect((await tasks()).map((t) => t.action)).toEqual([{ kind: "process", command: "echo mine" }]);
});

test("modes: plan and acceptEdits ask; auto saves without a card; a space an agent makes can't be looser", async () => {
  const { s, setMode, answered, unasked, taskBody, tasks } = await setup();
  for (const mode of ["plan", "acceptEdits"]) {
    await setMode(mode);
    const r = await answered({ method: "POST", path: "/api/tasks", body: taskBody(`echo ${mode}`) }, "deny");
    expect(r.result.status).toBe(403);
  }
  expect(await tasks()).toEqual([]);

  await setMode("default");
  // A space the worker makes runs in default, and asking for a looser one is refused.
  const helper = await unasked({
    method: "POST",
    path: "/api/spaces",
    body: { name: "Helper", parentId: HOME_SPACE_ID },
  });
  expect(helper.body.settings.permissionMode).toBe("default");
  const looser = await unasked({
    method: "POST",
    path: "/api/spaces",
    body: { name: "Loose", parentId: HOME_SPACE_ID, settings: { permissionMode: "auto" } },
  });
  expect(looser.status).toBe(403);

  await setMode("auto");
  expect((await unasked({ method: "POST", path: "/api/tasks", body: taskBody("echo auto") })).status).toBe(201);
  expect(
    (await unasked({ method: "PUT", path: "/api/hosts/box", body: { command: ["false"], roots: [s.dirs.projects] } }))
      .status,
  ).toBe(200);
  expect((await tasks()).map((t) => t.action)).toEqual([{ kind: "process", command: "echo auto" }]);
  // In auto, a space it makes runs in auto (its own mode).
  const autoSpace = await unasked({ method: "POST", path: "/api/spaces", body: { name: "Auto helper" } });
  expect(autoSpace.body.settings.permissionMode).toBe("auto");
});

test("bypassPermissions and auto don't ask; every other mode does", async () => {
  const asked: string[] = [];
  const approve = (mode: string) =>
    askOnPermissionCard({
      get: () => ({ modes: { currentModeId: mode } }) as never,
      askUser: async (_id, call) => {
        asked.push(mode);
        return call.title === "allow me";
      },
    });
  for (const mode of ["bypassPermissions", "auto"])
    expect(await approve(mode)("x", { title: "t", commands: ["c"] })).toBe(true);
  for (const mode of ["default", "acceptEdits", "plan", "dontAsk"])
    expect(await approve(mode)("x", { title: "t", commands: ["c"] })).toBe(false);
  expect(asked).toEqual(["default", "acceptEdits", "plan", "dontAsk"]);
});

test("a task that runs in its space's folder: re-pointing the space's folder asks again", async () => {
  const { s, task, answered, unasked, taskBody } = await setup();
  const approvedIn = s.folders.ensure(task.id);
  const created = await answered({ method: "POST", path: "/api/tasks", body: taskBody("touch ran-here") }, "allow");
  expect(toolCall(created.card).content[0]?.content.text).toContain(`cd '${approvedIn}'`);
  const id = created.result.body.id as string;
  const other = join(s.dirs.projects, "important");
  mkdirSync(other);
  // The agent points the space at another folder: the card shows the task's command there, and Deny keeps it.
  const patch = {
    method: "PATCH",
    path: `/api/spaces/${task.id}`,
    body: { settings: { folder: { kind: "existing", path: other } } },
  };
  const moved = await answered(patch, "deny");
  expect(toolCall(moved.card).content[0]?.content.text).toContain(`cd '${other}'\ntouch ran-here`);
  expect(moved.result).toMatchObject({ status: 403, body: { error: "denied" } });
  expect((await unasked({ method: "POST", path: `/api/tasks/${id}/run` })).status).toBeLessThan(300);
  await until(() => existsSync(join(approvedIn, "ran-here")), "the run where it was allowed");
  expect(existsSync(join(other, "ran-here"))).toBe(false);
});

test("space moves: Allow moves several tasks, other edits, a rename or a reparent don't ask, the user isn't asked", async () => {
  const { s, task, answered, unasked, taskBody, tasks } = await setup();
  const first = s.folders.ensure(task.id);
  for (const [name, command] of [
    ["One", "touch one"],
    ["Two", "touch two"],
  ] as const)
    expect(
      (await answered({ method: "POST", path: "/api/tasks", body: { ...taskBody(command), name } }, "allow")).result
        .status,
    ).toBe(201);
  // A task with its own cwd doesn't move with the space, and a prompt task has no command.
  const fixed = join(s.dirs.projects, "fixed");
  mkdirSync(fixed);
  await answered(
    { method: "POST", path: "/api/tasks", body: { ...taskBody("touch fixed", { cwd: fixed }), name: "Fixed" } },
    "allow",
  );
  const patch = (body: unknown) => ({ method: "PATCH", path: `/api/spaces/${task.id}`, body });

  // Edits that don't move the folder: no card.
  expect((await unasked(patch({ settings: { description: "for QA" } }))).status).toBe(200);
  expect((await unasked(patch({ name: "Task renamed" }))).status).toBe(200);
  expect(
    (await unasked({ method: "POST", path: `/api/spaces/${task.id}/move`, body: { parentId: HOME_SPACE_ID } })).status,
  ).toBe(200);
  expect(s.tasks.folderOf(task.id)).toBe(first);

  // A folder outside the roots: refused by the spaces route, with no card.
  expect(
    (await unasked(patch({ settings: { folder: { kind: "existing", path: "/etc" } } }))).status,
  ).toBeGreaterThanOrEqual(400);

  // Moving: one card naming both moving tasks, a cd + command block each, and not the task with its own cwd.
  const other = join(s.dirs.projects, "other");
  mkdirSync(other);
  const moved = await answered(patch({ settings: { folder: { kind: "existing", path: other } } }), "allow");
  const call = toolCall(moved.card);
  expect(call.title).toBe(`Move tasks “One”, “Two” to ${other}`);
  expect(call.content.map((c) => c.content.text)).toEqual([
    `\`\`\`sh\ncd '${other}'\ntouch one\n\`\`\``,
    `\`\`\`sh\ncd '${other}'\ntouch two\n\`\`\``,
  ]);
  expect(moved.result.status).toBe(200);
  expect(s.tasks.folderOf(task.id)).toBe(other);

  // Back to an Auto folder: asks too.
  const auto = await answered(patch({ settings: { folder: { kind: "auto" } } }), "deny");
  expect(toolCall(auto.card).title).toContain("Move tasks");
  expect(auto.result.status).toBe(403);
  expect(s.tasks.folderOf(task.id)).toBe(other);

  // A space with no command tasks moves without asking.
  const empty = join(s.dirs.projects, "empty");
  mkdirSync(empty);
  const bare = await s.createSpace("Bare", task.id);
  const r = await unasked({
    method: "PATCH",
    path: `/api/spaces/${bare.id}`,
    body: { settings: { folder: { kind: "existing", path: empty } } },
  });
  expect(r.status).toBe(200);

  // The user's own move never asks.
  expect(
    (
      await s.call(`/spaces/${task.id}`, {
        method: "PATCH",
        body: { settings: { folder: { kind: "existing", path: first } } },
      })
    ).status,
  ).toBe(200);
  expect((await tasks()).length).toBe(3);
});

test("space moves: changing the space's host asks when it has command tasks", async () => {
  const { s, task, answered, taskBody } = await setup();
  expect(
    (await s.call("/hosts/box", { method: "PUT", body: { command: ["false"], roots: [s.dirs.projects] } })).status,
  ).toBe(200);
  await answered({ method: "POST", path: "/api/tasks", body: taskBody("touch x") }, "allow");
  const before = s.tasks.folderOf(task.id);
  const r = await answered(
    { method: "PATCH", path: `/api/spaces/${task.id}`, body: { settings: { host: "box" } } },
    "deny",
  );
  expect(toolCall(r.card).title).toBe("Move tasks “Backup” to a new folder");
  expect(r.result).toMatchObject({ status: 403, body: { error: "denied" } });
  expect(Space.parse(await (await s.call(`/spaces/${task.id}`)).json()).settings.host).not.toBe("box");
  expect(s.tasks.folderOf(task.id)).toBe(before);
});
