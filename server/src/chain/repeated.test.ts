import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { sessionContext } from "./context";
import { makeServer, stopServers, until } from "./testing/server";

// What comes again after a restart isn't done twice. A server can't take over an agent's open calls yet, so here every
// call of one agent's has the id a test gives it, as a call that comes again would.

const repeating = vi.hoisted(() => ({ id: undefined as string | undefined }));
vi.mock("../agents/holder/current-call", async (original) => {
  const actual = await original<typeof import("../agents/holder/current-call")>();
  return { ...actual, callId: (host: string, call: string) => repeating.id ?? actual.callId(host, call) };
});
afterEach(async () => {
  repeating.id = undefined;
  await stopServers();
});

test("a message or report whose call comes again is there once, and not under another text", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam();
  repeating.id = randomUUID();
  const first = await s.result(worker, "message_agent", { spaceId: top.id, text: "hello" });
  expect(first.entryId).toBe(repeating.id);
  await until(async () => (await s.inboxOf(lead)).every((e) => e.deliveredAt), "delivery");
  // Also once it was delivered.
  expect((await s.result(worker, "message_agent", { spaceId: top.id, text: "hello" })).entryId).toBe(repeating.id);
  expect((await s.tool(worker, "message_agent", { spaceId: top.id, text: "other" })).result.isError).toBe(true);
  expect((await s.inboxOf(lead)).map((e) => e.text)).toEqual(["hello"]);

  repeating.id = randomUUID();
  for (let i = 0; i < 2; i++) await s.result(worker, "report", { text: "done" });
  expect((await s.inboxOf(lead)).map((e) => e.text)).toEqual(["hello", "done"]);
}, 30_000);

test("the first message to a space without an agent, sent again, goes once and has its preamble once", async () => {
  const s = makeServer();
  const { task, worker } = await s.spaceTeam();
  const child = await s.createSpace("Child", task.id);
  s.spaces.change(child.id, { settings: { preamble: "Read this first." } });
  repeating.id = randomUUID();
  for (let i = 0; i < 2; i++) await s.result(worker, "message_agent", { spaceId: child.id, text: "go", task: "Go" });
  const agent = s.spaceAgents.of(child.id);
  expect((await s.inboxOf(agent?.id as string)).map((e) => e.text)).toEqual(["Read this first.\n\ngo"]);
  expect(s.tracker.requests.map((r) => r.title)).toEqual(["Go"]);
}, 30_000);

test("a turn's end told twice by its hook counts once", async () => {
  const s = makeServer();
  const { worker } = await s.spaceTeam();
  repeating.id = randomUUID();
  await s.result(worker, "turn_stopped");
  await s.result(worker, "turn_stopped");
  expect(s.state(worker)).toBe("idle");
  expect((await s.activityOf(worker)).filter((e) => e.type === "session_crashed")).toEqual([]);
}, 30_000);

test("an entry whose prompt was logged before the stop isn't sent again, and is owed; one whose steer wasn't taken is", async () => {
  const s = makeServer();
  const { lead, worker } = await s.spaceTeam();
  // Both wait for a turn that the stop cuts off.
  for (const id of [worker, lead]) expect((await s.prompt(id, "wait")).status).toBe(202);
  const taken = s.chain.send({ to: worker, from: lead, kind: "message", text: "taken" });
  const steered = s.chain.send({ to: lead, from: null, kind: "message", text: "steered" });
  const refused = s.chain.send({ to: lead, from: null, kind: "message", text: "refused" });
  await stopServers();
  const log = (id: string, lines: object[]) => {
    const file = join(s.dirs.config, "log", `${id}.jsonl`);
    writeFileSync(
      file,
      lines
        .map((l, i) =>
          JSON.stringify({ v: 1, seq: 9000 + i, pos: 90_000 + i, ts: new Date().toISOString(), sessionId: id, ...l }),
        )
        .join("\n")
        .concat("\n"),
      { flag: "a" },
    );
  };
  log(worker, [{ type: "prompt", text: "taken", command: "c1", entry: taken.id }]);
  log(lead, [
    { type: "steer_sent", text: "steered", command: "c2", entry: steered.id },
    { type: "prompt", steering: true, text: "steered", command: "c2", entry: steered.id },
    { type: "steer_sent", text: "refused", command: "c3", entry: refused.id },
  ]);

  const after = makeServer(s.dirs);
  await until(async () => (await after.inboxOf(lead)).every((e) => e.deliveredAt), "delivery");
  await after.idle(lead);
  const prompted = async (id: string) =>
    (await after.activityOf(id)).flatMap((e) => (e.type === "prompt" && e.entry ? [e.entry] : []));
  expect(await prompted(worker)).toEqual([taken.id]);
  expect((await prompted(lead)).sort()).toEqual([steered.id, refused.id].sort());
  expect((await after.inboxOf(worker)).find((e) => e.id === taken.id)?.deliveredAt).toBeTruthy();
}, 30_000);

test("a prompt and a steer name their command and entry in the log, before what comes of them", async () => {
  const s = makeServer();
  const { lead } = await s.spaceTeam();
  expect((await s.prompt(lead, "wait")).status).toBe(202);
  await until(() => s.state(lead) === "running");
  const entry = s.chain.send({ to: lead, from: null, kind: "message", text: "change course", steer: true });
  await until(async () => (await s.inboxOf(lead)).every((e) => e.deliveredAt), "the steer");
  await s.idle(lead);
  const log = await s.activityOf(lead);
  const sent = log.findIndex((e) => e.type === "steer_sent");
  const taken = log.findIndex((e) => e.type === "prompt" && e.steering);
  expect(log[sent]).toMatchObject({ entry: entry.id, command: expect.any(String) });
  expect(taken).toBeGreaterThan(sent);
  expect(log[taken]).toMatchObject({ entry: entry.id, command: (log[sent] as { command: string }).command });
  expect(log.filter((e) => e.type === "prompt").every((e) => e.type === "prompt" && e.command)).toBe(true);
}, 30_000);

test("a first message cut off while its agent started goes to it after the restart; without one, only the preamble is back", async () => {
  const s = makeServer();
  const { task, worker } = await s.spaceTeam();
  const started = await s.createSpace("Started", task.id);
  const agent = await s.startSpace(started);
  const empty = await s.createSpace("Empty", task.id);
  await stopServers();
  const job = (id: string, spaceId: string) => ({
    id,
    spaceId,
    from: worker,
    text: "go",
    preamble: "First.",
  });
  const jobs = [job(randomUUID(), started.id), job(randomUUID(), empty.id)];
  writeFileSync(join(s.dirs.config, "first-messages.json"), JSON.stringify(jobs));

  const after = makeServer(s.dirs);
  after.spaceAgents.sendCutOff();
  expect((await after.inboxOf(agent)).map((e) => [e.id, e.text])).toEqual([[jobs[0]?.id, "First.\n\ngo"]]);
  expect(after.spaceAgents.of(empty.id)).toBeUndefined();
  expect(after.spaces.get(empty.id).settings.preamble).toBe("First.");
  await until(async () => (await after.inboxOf(agent)).every((e) => e.deliveredAt), "delivery");
  await stopServers();
  const third = makeServer(s.dirs);
  third.spaceAgents.sendCutOff();
  expect(await third.inboxOf(agent)).toHaveLength(1);
}, 30_000);

test("a first message cut off by a stop still says which machine it came from, when its sender is gone", async () => {
  const s = makeServer();
  const { task } = await s.spaceTeam();
  const agent = await s.startSpace(await s.createSpace("Started", task.id));
  await stopServers();
  const job = {
    id: randomUUID(),
    spaceId: s.agents.get(agent)?.spaceId,
    from: randomUUID(),
    fromHost: "box",
    text: "go",
  };
  writeFileSync(join(s.dirs.config, "first-messages.json"), JSON.stringify([job]));
  // It may write to agents here.
  const hosts = { box: { command: ["false"], roots: ["/"], level: "chat-only" } };
  writeFileSync(join(s.dirs.config, "settings.json"), JSON.stringify({ hosts }));
  const after = makeServer(s.dirs);
  after.spaceAgents.sendCutOff();
  await until(async () => (await after.inboxOf(agent)).every((e) => e.deliveredAt), "delivery");
  // The reply before it is there already, and the new one comes after its message is marked delivered.
  await until(
    () => after.agents.lastMessage(agent)?.includes('an agent on the machine "box"') || undefined,
    "its turn",
  );
}, 30_000);

test("an agent whose worker was being made at a stop is told what came of it, once", async () => {
  const s = makeServer();
  const { task, worker } = await s.spaceTeam();
  const made = await s.createSpace("Made", task.id);
  const ready = await s.createSpace("Ready", task.id);
  const brief = randomUUID();
  const readyAgent = await s.startSpace(ready);
  s.chain.send({ to: readyAgent, from: worker, kind: "message", text: "go", id: brief });
  await until(async () => (await s.inboxOf(readyAgent)).every((e) => e.deliveredAt), "delivery");
  await stopServers();
  const job = { callerId: worker, name: "W" };
  writeFileSync(
    join(s.dirs.config, "worker-jobs.json"),
    JSON.stringify([
      { ...job, id: randomUUID(), spaceId: made.id },
      { ...job, id: randomUUID() },
      { ...job, id: randomUUID(), callerId: "gone" },
      { ...job, id: brief, spaceId: ready.id },
    ]),
  );
  const after = makeServer(s.dirs);
  after.workers.tellCutOff();
  const told = (await after.inboxOf(worker)).map((e) => e.text);
  expect(told).toHaveLength(3);
  expect(told[0]).toContain(`Its space ${made.id} is there, but nobody has the brief`);
  expect(told[1]).toContain("check before you try again");
  expect(told[2]).toContain(`is ready: space ${ready.id}. It has its brief`);
  await stopServers();
  const third = makeServer(s.dirs);
  third.workers.tellCutOff();
  expect(await third.inboxOf(worker)).toHaveLength(3);
}, 30_000);

test("the tasks, workflows and briefing count as told only once the agent has them", async () => {
  const s = makeServer();
  const { task, lead, worker } = await s.spaceTeam();
  const tidy = s.flows.create("tidy");
  s.flows.change(tidy.id, tidy.version, { description: "Tidies up" });
  await s.call("/requests", { method: "POST", body: { space: task.id, title: "Sweep" } });
  const context = sessionContext(s);
  const lost: (() => void)[] = [];
  const first = context.prompt(worker, "", (told) => void lost.push(told));
  expect(first).toContain("Sweep");
  expect(first).toContain("tidy");
  // The answer never got there, so the next one says it all again.
  const given: (() => void)[] = [];
  expect(context.prompt(worker, "", (told) => void given.push(told))).toBe(first);
  // Only what the agent was told: the user has changed the tasks again since.
  await s.call("/requests", { method: "POST", body: { space: task.id, title: "Mop" } });
  for (const told of given) told();
  expect(context.prompt(worker, "", () => undefined)).toMatch(/The user changed.*Mop/s);
  expect(context.prompt(worker, "")).not.toContain("tidy");
  expect(context.prompt(worker, "")).not.toContain("The user changed");

  await s.ask(worker, "something new");
  const news = await s.agents.autonomousBriefing(lead, () => undefined);
  expect(news).toBeTruthy();
  expect(await s.agents.autonomousBriefing(lead)).toBeTruthy();
  expect(await s.agents.autonomousBriefing(lead)).toBeUndefined();
}, 30_000);

test("while the server stops no turn is started, and what waited in the inbox goes with the next server", async () => {
  const s = makeServer();
  const { lead, worker } = await s.spaceTeam();
  s.agents.takeNoMore();
  const refused = await s.prompt(worker, "too late");
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ error: expect.stringContaining("restarting") });
  const { id } = s.chain.send({ to: worker, from: lead, kind: "message", text: "for later" });
  await stopServers();
  const after = makeServer(s.dirs);
  expect(await after.inboxOf(worker)).toMatchObject([{ id }]);
  expect((await after.inboxOf(worker))[0]?.deliveredAt).toBeUndefined();
  after.chain.start(new Set());
  await until(async () => (await after.inboxOf(worker)).every((e) => e.deliveredAt), "delivery");
  await after.idle(worker);
  expect(after.agents.lastMessage(worker)).toContain("for later");
  expect(after.agents.lastMessage(worker)).not.toContain("too late");
}, 30_000);
