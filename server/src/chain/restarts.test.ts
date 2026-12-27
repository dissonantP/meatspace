import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ActivityEvent, Space, TaskView } from "@meatspace/shared";
import { afterEach, expect, onTestFinished, test } from "vitest";
import { Holder } from "../agents/holder/holder";
import { spawnAgent } from "../agents/holder/process";
import { RemoteHolder } from "../agents/holder/remote";
import { serveHolder } from "../agents/holder/serve";
import { fakeAgentCommand } from "../agents/testing/fake";
import { makeServer, stopServers, tmp, until } from "./testing/server";

// One server after another over agents that run in a process of their own, and go on in between.

afterEach(stopServers);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function machine() {
  const dirs = { config: tmp(), transcripts: tmp(), projects: tmp() };
  const socket = mkdtempSync(join(tmpdir(), "hold-"));
  const holder = new Holder(() => spawnAgent(fakeAgentCommand(dirs.transcripts)));
  const served = await serveHolder(holder, socket);
  onTestFinished(async () => {
    await stopServers();
    holder.end();
    await served.close();
  });
  return async () => {
    const s = makeServer(dirs, undefined, undefined, undefined, {
      describeIdle: false,
      holder: new RemoteHolder(socket, 1000),
    });
    const taken = await s.begin();
    return { ...s, taken };
  };
}

type Server = Awaited<ReturnType<Awaited<ReturnType<typeof machine>>>>;

const runEnds = async (s: Server, task: string) =>
  ((await s.activityOf(`task-${task}`)) as ActivityEvent[]).filter((e) => e.type === "task_run_ended");

/** A space with an agent, and a schedule whose prompt it's now at. */
async function atSchedule(s: Server, text: string) {
  const space = await s.createSpace("Work");
  const agent = await s.startSpace(space);
  const res = await s.call("/tasks", {
    method: "POST",
    body: { name: "t", spaceId: space.id, schedule: "0 0 1 1 *", action: { kind: "prompt", text } },
  });
  const task = TaskView.parse(await res.json());
  void s.call(`/tasks/${task.id}/run`, { method: "POST" });
  await until(() => s.state(agent) === "running", "the run's turn");
  return { space, agent, task };
}

test("a schedule's run goes on over a restart, and ends as its turn does", async () => {
  const start = await machine();
  const first = await start();
  const { agent, task } = await atSchedule(first, "slowly");
  await first.leave();
  const second = await start();
  expect([...second.taken]).toEqual([agent]);
  expect(TaskView.parse(await (await second.call(`/tasks/${task.id}`)).json()).running).toBe(true);
  const [end] = await until(async () => {
    const all = await runEnds(second, task.id);
    return all.length ? all : undefined;
  }, "the run's end");
  expect(end).toMatchObject({ outcome: "ok", prompted: agent });
  expect(end?.type === "task_run_ended" && end.output).toMatch(/19/);
  await second.leave();
  const third = await start();
  expect(await runEnds(third, task.id)).toHaveLength(1);
});

test("a schedule's run whose turn ended while no server ran is ended by the next one", async () => {
  const start = await machine();
  const first = await start();
  const { agent, task } = await atSchedule(first, "slowly");
  await first.leave();
  await wait(2500);
  const second = await start();
  const [end] = await until(async () => {
    const all = await runEnds(second, task.id);
    return all.length ? all : undefined;
  }, "the run's end");
  expect(end).toMatchObject({ outcome: "ok", prompted: agent });
});

test("a restart an agent asked for is done by the next server, once its turn ends", async () => {
  const start = await machine();
  const first = await start();
  const space = Space.parse(await first.createSpace("Work"));
  const agent = await first.startSpace(space);
  await first.prompt(agent, "slowly");
  first.spaceAgents.requestRestart(space.id);
  await first.leave();
  const second = await start();
  expect(second.state(agent)).toBe("running");
  const said = await until(
    async () =>
      ((await second.activityOf(agent)) as ActivityEvent[]).find(
        (e) => e.type === "prompt" && JSON.stringify(e).includes("Meatspace restarted you at your request"),
      ),
    "word of its restart",
  );
  expect(said).toBeTruthy();
  await second.idle(agent);
  await second.leave();
  const third = await start();
  await wait(300);
  expect(third.state(agent)).toBe("idle");
  const told = ((await third.activityOf(agent)) as ActivityEvent[]).filter(
    (e) => e.type === "prompt" && JSON.stringify(e).includes("Meatspace restarted you at your request"),
  );
  expect(told).toHaveLength(1);
});

test("an agent's tools work with the server that took it over", async () => {
  const start = await machine();
  const first = await start();
  const agent = await first.startSpace(await first.createSpace("Work"));
  const before = await first.result(agent, "whoami");
  await first.leave();
  const second = await start();
  expect(await second.result(agent, "whoami")).toEqual(before);
  expect(await second.result(agent, "create_space", { name: "Below" })).toBeTruthy();
});
