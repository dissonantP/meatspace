import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ActivityEvent, Space, TaskView } from "@meatspace/shared";
import { expect, test, vi } from "vitest";
import { buildServer, machine } from "./testing/killed";

// Task 490: a scheduled command runs on the machine it was saved for, here over a real connection to a real client.

buildServer();

const NEVER = "0 0 1 1 *";

type Server = Awaited<ReturnType<Awaited<ReturnType<typeof machine>>["start"]>>;

const command = (spaceId: string, command: string, action: object = {}) => ({
  name: "cmd",
  spaceId,
  schedule: NEVER,
  action: { kind: "process", command, ...action },
});

const create = async (s: Server, body: object) => TaskView.parse(await s.call("/tasks", body));
const view = async (s: Server, id: string) => TaskView.parse(await s.call(`/tasks/${id}`));

/** Runs it and waits for the run to end. */
async function ran(s: Server, id: string) {
  const ends = async () => {
    const page = await s.call(`/activity/sessions/task-${id}`).catch(() => ({ events: [] }));
    return (page.events as ActivityEvent[]).filter((e) => e.type === "task_run_ended");
  };
  const before = (await ends()).length;
  await s.call(`/tasks/${id}/run`, {});
  return vi.waitFor(
    async () => {
      const all = await ends();
      expect(all.length).toBeGreaterThan(before);
      return all.at(-1) as Extract<ActivityEvent, { type: "task_run_ended" }>;
    },
    { timeout: 20_000, interval: 50 },
  );
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A command that says it started, in `file`, and then goes on. */
const lasting = (file: string) => `echo $$ > ${file}; sleep 60`;
const pidIn = (file: string) =>
  vi.waitFor(
    () => {
      expect(existsSync(file) && readFileSync(file, "utf8").endsWith("\n")).toBe(true);
      return Number(readFileSync(file, "utf8"));
    },
    { timeout: 10_000, interval: 50 },
  );
const gone = (pid: number) => vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000, interval: 50 });

test("a command runs on its space's machine, is stopped, and stays that machine's", { timeout: 90_000 }, async () => {
  const m = await machine(true, { terminals: true });
  const s = await m.start();
  const { id: space } = await s.createSpace("Work");
  const task = await create(s, command(space, "echo from there; exit 3"));
  expect(task).toMatchObject({ machine: "box", held: false });
  expect(await ran(s, task.id)).toMatchObject({
    outcome: "failed",
    exitCode: 3,
    output: "from there\n",
    fromHost: "box",
  });
  // In the space's folder there.
  const where = await create(s, command(space, "pwd"));
  const pwd = await ran(s, where.id);
  expect(pwd).toMatchObject({ outcome: "ok" });
  expect(pwd.output?.trim()).toBe(Space.parse(await s.call(`/spaces/${space}`)).settings.folder?.path);

  const flag = join(m.config, "pid");
  const long = await create(s, command(space, lasting(flag)));
  const stopped = ran(s, long.id);
  const pid = await pidIn(flag);
  await s.call(`/tasks/${long.id}/stop`, {});
  expect(await stopped).toMatchObject({ outcome: "failed", error: "it was stopped" });
  await gone(pid);

  // The server's restart ends it there too.
  writeFileSync(flag, "");
  await s.call(`/tasks/${long.id}/run`, {});
  const again = await pidIn(flag);
  await s.stopped();
  await gone(again);
  const next = await m.start();
  expect((await view(next, long.id)).lastOutcome).toBe("failed");

  // Its space moved: it's that machine's still, and runs nowhere until the user says where.
  await next.call(`/spaces/${space}`, { settings: { host: "local", folder: { kind: "auto" } } }, "PATCH");
  expect(await view(next, task.id)).toMatchObject({ machine: "box", held: true });
  expect(await ran(next, task.id)).toMatchObject({
    outcome: "failed",
    error: expect.stringContaining("it was saved for box, and its space is on Meatspace's machine now"),
  });
  expect(await next.call(`/tasks/${task.id}/here`, {})).toMatchObject({ machine: "local", held: false });
  const here = await ran(next, task.id);
  expect(here).toMatchObject({ outcome: "failed", exitCode: 3 });
  expect(here.fromHost).toBeUndefined();
});

test("a machine that doesn't allow terminals runs no command", { timeout: 90_000 }, async () => {
  const m = await machine(true);
  const s = await m.start();
  const { id: space } = await s.createSpace("Work");
  const task = await create(s, command(space, "echo no"));
  expect(await ran(s, task.id)).toMatchObject({
    outcome: "failed",
    error: "terminals are off on this machine, and so are commands",
  });
});
