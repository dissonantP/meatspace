import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "./testing/server";

// What a deploy that waits for the agents holds back (see ../health/restart-wait.ts).

afterEach(stopServers);

const settle = () => new Promise((r) => setTimeout(r, 300));
type Server = ReturnType<typeof makeServer>;
const waitingTexts = (s: Server, id: string) => s.inbox.waiting(id).map((e) => e.text);
const delivered = (s: Server, id: string, text: string) =>
  until(() => s.inbox.of(id).some((e) => e.text === text && e.deliveredAt), `"${text}" delivered`);

test("a hold keeps agents' messages waiting while the user's go through, and its end delivers them", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam();
  const { release } = s.chain.hold();
  await s.result(worker, "message_agent", { spaceId: top.id, text: "from an agent" });
  await settle();
  expect(waitingTexts(s, lead)).toEqual(["from an agent"]);
  expect(s.state(lead)).toBe("idle");

  // Sent at once, and queued behind the agent's message while a turn runs.
  await s.prompt(lead, "slowly");
  await s.prompt(lead, "queued by the user", { queue: true });
  await delivered(s, lead, "queued by the user");
  await s.idle(lead);
  await settle();
  expect(waitingTexts(s, lead)).toEqual(["from an agent"]);

  release();
  await delivered(s, lead, "from an agent");
}, 30_000);

test("a hold doesn't keep a message from an agent the restart waits for, nor one the user sends now", async () => {
  const s = makeServer();
  const { top, task, lead, worker } = await s.spaceTeam();
  // Between turns, but with background work: the restart waits for it, so it must hear what it waits for.
  await s.ask(worker, "monitor");
  await until(() => s.agents.atWork().some((w) => w.id === worker), "background work");
  let waits = false;
  const { changed } = s.chain.hold((spaceId) => waits && spaceId === task.id);
  s.chain.send({ to: worker, from: lead, kind: "message", text: "the answer" });
  await settle();
  expect(s.spaceAgents.queueOf(task.id)).toMatchObject([{ held: true }]);
  waits = true;
  changed();
  await delivered(s, worker, "the answer");
  expect(s.spaceAgents.queueOf(task.id)).toEqual([]);

  const { id } = s.chain.send({ to: lead, from: worker, kind: "message", text: "for later" });
  await settle();
  expect(s.spaceAgents.queueOf(top.id)).toMatchObject([{ text: "for later", held: true }]);
  await s.chain.sendNow(lead, id);
  await delivered(s, lead, "for later");
}, 30_000);

test("waking an agent during a hold leaves its message waiting", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam();
  await s.agents.sleepNow(lead);
  s.chain.hold((spaceId) => spaceId === top.id);
  s.chain.send({ to: lead, from: worker, kind: "message", text: "for later" });
  await s.agents.wake(lead);
  await settle();
  expect(waitingTexts(s, lead)).toEqual(["for later"]);
  expect(s.state(lead)).toBe("idle");
}, 30_000);

test("a queue says it's held while the hold lasts, except for a turn that's running", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam();
  const queues: (boolean | undefined)[][] = [];
  const stop = s.spaceAgents.watchInbox(top.id, (e) => {
    if (e.type === "queue") queues.push(e.entries.map((entry) => entry.held));
  });
  await s.prompt(lead, "wait");
  s.chain.send({ to: lead, from: worker, kind: "message", text: "news" });
  const { release } = s.chain.hold();
  expect(queues.at(-1)).toEqual([undefined]);
  await s.call(`/agents/sessions/${lead}/cancel`, { method: "POST" });
  await until(() => queues.at(-1)?.[0], "held once the turn is over");
  release();
  await until(() => queues.at(-1)?.length === 0, "delivered");
  stop();
}, 30_000);

test("a task's prompt that's on its way isn't held, as its result would be lost with the server", async () => {
  const s = makeServer();
  const { top, lead } = await s.spaceTeam();
  s.chain.hold();
  const task = s.tasks.create({
    name: "Ask",
    spaceId: top.id,
    schedule: "0 0 1 1 *",
    action: { kind: "prompt", text: "from a task" },
    enabled: true,
  } as never);
  s.tasks.runNow(task.id);
  await delivered(s, lead, "from a task");
}, 30_000);

test("a steer into a running turn goes in during a hold; one that would start a turn waits", async () => {
  const s = makeServer();
  const { lead, worker } = await s.spaceTeam();
  s.chain.hold();
  s.chain.send({ to: lead, from: worker, kind: "message", text: "to an idle agent", steer: true });
  await settle();
  expect(waitingTexts(s, lead)).toEqual(["to an idle agent"]);
  await s.prompt(lead, "wait");
  s.chain.send({ to: lead, from: worker, kind: "message", text: "into the turn", steer: true });
  await delivered(s, lead, "into the turn");
}, 30_000);

test("what a hold kept back is delivered after the restart, to an agent that never had a turn too", async () => {
  const before = makeServer();
  const { top, lead, worker } = await before.spaceTeam();
  before.chain.hold();
  await before.result(worker, "message_agent", { spaceId: top.id, text: "held until the restart" });
  const { spaceId } = await before.result(lead, "start_worker", {
    name: "Fresh",
    brief: "held brief",
    folder: { kind: "existing", path: before.dirs.projects },
  });
  await settle();
  // Claude Code writes no transcript before a first turn, so this one can't be loaded again.
  rmSync(join(before.dirs.transcripts, `${before.spaceAgents.of(spaceId)?.id}.json`));
  expect(waitingTexts(before, lead)).toEqual(["held until the restart"]);
  await stopServers();

  const after = makeServer(before.dirs);
  await delivered(after, lead, "held until the restart");
  await until(() => {
    const fresh = after.spaceAgents.of(spaceId);
    return fresh && after.inbox.of(fresh.id).some((e) => e.text.includes("held brief") && e.deliveredAt);
  }, "the new worker's brief");
}, 30_000);
