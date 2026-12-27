import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, test, vi } from "vitest";
import { count, killedAnywhere, machine, type Server, said } from "./testing/killed";

killedAnywhere(false);

test("a planned stop waits for a running tool call, whose agent gets the answer", { timeout: 60_000 }, async () => {
  const m = await machine();
  const first = await m.start();
  const { id: space } = await first.createSpace("Work");
  await first.prompt(space, "hello");
  const { id } = await first.idle(space);
  m.program("git", `sleep 3; PATH=\${PATH#*${delimiter}} exec git "$@"`);
  const body = { name: "Made slowly", settings: { folder: { kind: "new-repo" } } };
  await first.prompt(space, `mcp app_api ${JSON.stringify({ method: "POST", path: "/api/spaces", body })}`);
  await vi.waitFor(() => expect(m.toolCalls()).toContain("app_api"), 5_000);
  expect(m.toolCalls()).not.toContain('"result"');
  await first.stopped();
  expect(m.toolCalls()).toContain('"result"');
  const next = await m.start();
  await next.idle(space);
  expect(said(m, id)).toHaveLength(2);
  expect(said(m, id).at(-1)).toContain("Made slowly");
  expect(count(m, id, "turn_end")).toBe(2);
});

test("on hold after a reboot nothing goes on by itself, a restart later too, until it's released", {
  timeout: 90_000,
}, async () => {
  const m = await machine();
  const first = await m.start();
  const [work, other, third] = [
    (await first.createSpace("Work")).id,
    (await first.createSpace("Other")).id,
    (await first.createSpace("Third")).id,
  ];
  const ids: Record<string, string> = {};
  for (const space of [work, other, third]) {
    await first.prompt(space, "hello");
    ids[space] = (await first.idle(space)).id;
  }
  const of = (space: string) => ids[space] ?? "";
  const tell = (to: string, text: string) => `mcp message_agent ${JSON.stringify({ spaceId: to, text })}`;
  // A turn that's cut off, with a message from an agent and one from the user waiting for its end; and an overdue task.
  await first.prompt(work, "wait");
  await first.prompt(other, tell(work, "from before"));
  await first.idle(other);
  await first.prompt(work, "the user's own");
  const action = { kind: "prompt", text: "from the schedule" };
  const task = await first.call("/tasks", { name: "t", spaceId: third, schedule: "0 0 1 1 *", action });
  await m.reboot();
  const clocks = join(m.config, "data/schedule.json");
  const lastRuns = existsSync(clocks) ? JSON.parse(readFileSync(clocks, "utf8")) : {};
  writeFileSync(clocks, JSON.stringify({ ...lastRuns, [`task:${task.id}`]: Date.now() - 800 * 86_400_000 }));

  // What an older version left of a first message and a worker that were on their way: without the time.
  const onTheirWay = {
    "first-messages.json": { id: randomUUID(), spaceId: work, from: of(other), text: "a first message" },
    "worker-jobs.json": { id: randomUUID(), callerId: of(work), name: "Helper" },
  };
  const left = () =>
    Object.keys(onTheirWay).map((f) => JSON.parse(readFileSync(join(m.config, "data", f), "utf8")).length);
  for (const [file, job] of Object.entries(onTheirWay))
    writeFileSync(join(m.config, "data", file), JSON.stringify([job]));

  const marker = join(m.config, "on-hold");
  writeFileSync(marker, "");
  const prompts = () => [work, third].map((space) => count(m, of(space), "prompt"));
  const before = prompts();
  const nothingStarts = async (server: Server) => {
    expect(await server.call("/health")).toMatchObject({ onHold: true });
    await new Promise((r) => setTimeout(r, 2000));
    expect(prompts()).toEqual(before);
    expect(m.log(`task-${task.id}`)).toEqual([]);
    expect(left()).toEqual([1, 1]);
  };
  const held = await m.start();
  await nothingStarts(held);
  // The user can chat. The agent is told of the hold, and what it sends waits.
  await held.prompt(other, "anyone there?");
  await vi.waitFor(
    () => expect(said(m, of(other)).at(-1)).toMatch(/Meatspace is on hold[\s\S]*anyone there\?/),
    10_000,
  );
  await held.idle(other);
  await held.prompt(other, tell(third, "from the hold"));
  await vi.waitFor(() => expect(said(m, of(other)).at(-1)).toMatch(/entryId/), 10_000);
  await held.stopped();
  const again = await m.start();
  await nothingStarts(again);
  await again.stopped();

  rmSync(marker);
  const next = await m.start();
  expect(await next.call("/health")).not.toHaveProperty("onHold");
  const answers = (space: string, text: string) => said(m, of(space)).filter((t) => t.includes(text));
  await vi.waitFor(() => {
    expect(answers(work, "The turn you go on with is from before Meatspace was put on hold")).toHaveLength(1);
    for (const text of ["from before", "a first message", 'Your worker "Helper" didn\'t start'])
      expect(answers(work, text)).toContainEqual(expect.stringMatching(/sent before Meatspace was put on hold/));
    expect(answers(work, "the user's own")).toEqual([expect.not.stringContaining("on hold")]);
    expect(answers(third, "from the hold")).toEqual([expect.not.stringContaining("put on hold")]);
  }, 20_000);
  // The run it missed isn't made up for.
  expect(m.log(`task-${task.id}`)).toEqual([]);
  expect(Date.parse((await next.call(`/tasks/${task.id}`)).nextRun)).toBeGreaterThan(Date.now());
  expect(JSON.parse(readFileSync(join(m.config, "data/held-since.json"), "utf8"))).toMatchObject({ released: true });
  expect(left()).toEqual([0, 0]);
});

test("on hold, an agent whose wakeup went with an update of what runs the agents hears of it once it's released", {
  timeout: 90_000,
}, async () => {
  const m = await machine();
  const marker = join(m.config, "on-hold");
  writeFileSync(marker, "");
  const held = await m.start();
  const { id: space } = await held.createSpace("Work");
  await held.prompt(space, "wake me in 3600");
  const { id } = await held.idle(space);
  const before = count(m, id, "prompt");
  m.updateAgents();
  // It looks for the mark every 10 seconds.
  await vi.waitFor(() => expect(held.output()).toContain("agents: the new version runs"), 25_000);
  await new Promise((r) => setTimeout(r, 1000));
  expect(count(m, id, "prompt")).toBe(before);
  expect(m.log(id).filter((e) => e.type === "wakeup_set" && e.lost)).toEqual([]);
  await held.stopped();
  const told = () => said(m, id).filter((text) => text.includes("lost the wakeup you had scheduled"));
  expect(told()).toEqual([]);

  rmSync(marker);
  const next = await m.start();
  await vi.waitFor(() => expect(told()).toHaveLength(1), 10_000);
  // The wakeup is from the hold, not from before it.
  expect(told()[0]).not.toContain("put on hold");
  await next.idle(space);
  await next.stopped();
  await m.start();
  await new Promise((r) => setTimeout(r, 1000));
  expect(told()).toHaveLength(1);
});
