import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { mergeChanges } from "./briefings";
import { commandSummarizer } from "./summarizer";
import { makeServer, stopServers, until } from "./testing/server";

// Briefings and branch summaries, end to end with the fake ACP agent (which echoes a
// prompt it has no command for, so a reply shows what the agent was given) and a fake summarizer.

afterEach(stopServers);

const briefed = (reply: string) => reply.startsWith("echo: [Meatspace briefing ");

test("a space's agent with no subspaces is never briefed, and a slash command isn't either", async () => {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  await s.ask(worker, "hello");
  expect(briefed(await s.ask(worker, "hello again"))).toBe(false);
  // A command keeps the change for the next prompt.
  const res = await s.call(`/agents/sessions/${manager}/commands/plan`, { method: "POST", body: {} });
  expect(res.status, await res.clone().text()).toBe(202);
  await s.idle(manager);
  expect(briefed(await s.ask(manager, "now"))).toBe(true);
}, 30_000);

test("the facts go even when the summary fails", async () => {
  const s = makeServer(undefined, undefined, async () => {
    throw new Error("summarizer down");
  });
  const { lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  await s.ask(worker, "reply with keep going?");
  const reply = await s.ask(manager, "status?");
  expect(briefed(reply)).toBe(true);
  expect(reply).toContain("couldn't write a summary: summarizer down");
  expect(reply).toMatch(/Facts:\n- Team \/ Task \(agent [^)]+\): waiting on the user: .*keep going\?\./);
  const errors = (await s.activityOf(manager)).filter((e) => e.type === "error");
  expect(errors.map((e) => (e as { message: string }).message)).toContain("briefing summary failed: summarizer down");
}, 30_000);

test("a space with nothing that needs action has no Facts section", async () => {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  await s.ask(worker, "hello");
  const reply = await s.ask(manager, "status?");
  expect(briefed(reply)).toBe(true);
  expect(reply).not.toContain("Facts:");
}, 30_000);

test("a change merged from several chunks says each thing once", () => {
  const change = (waiting: string[], failed: string[] = []) => ({
    sessionId: "a",
    place: ["Team"],
    turns: 1,
    failed,
    crashed: [],
    crashedMidTurn: 0,
    waiting,
    reportedTo: [],
  });
  const [merged] = mergeChanges([change(["the user: ok?"]), change(["the user: ok?"]), change(["the user: later?"])]);
  expect(merged?.waiting).toEqual(["the user: ok?", "the user: later?"]);
  expect(merged?.turns).toBe(3);
}, 30_000);

test("a report delivered from the inbox carries the pending briefing, which isn't repeated", async () => {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  await s.ask(worker, "do the thing");
  // The worker reports to the manager in its turn: the report's delivery starts a turn, so it carries the briefing.
  await s.result(worker, "report", { text: "done the thing" });
  const delivered = await until(async () => (await s.inboxOf(manager)).find((e) => e.deliveredAt), "delivery");
  await s.idle(manager);
  const prompt = (await s.activityOf(manager)).findLast((e) => e.type === "prompt") as { text: string };
  expect(prompt.text).toContain(`entry ${delivered.id}`);
  expect(prompt.text).toContain("Meatspace briefing");
  expect(briefed(await s.ask(manager, "anything else?"))).toBe(false);
}, 30_000);

test("failed, crashed and waiting agents and reports further down are in the facts", async () => {
  const s = makeServer();
  const { task, lead: manager, worker } = await s.spaceTeam();
  // Deep's agent reports to Task's, the worker.
  const deep = await s.startSpace(await s.createSpace("Sub", task.id));
  await s.ask(manager, "hi");
  // Deep reports to the worker (its manager), not to the top manager.
  await s.result(deep, "report", { text: "deep work" });
  await s.idle(worker);
  // A question left open.
  expect((await s.prompt(deep, "ask")).status).toBe(202);
  await until(async () => (await s.activityOf(deep)).some((e) => e.type === "question_request"), "the question");
  await s.agents.refreshBriefing(manager, { force: true });
  const reply = await s.ask(manager, "status?");
  expect(reply).toMatch(
    new RegExp(`- Team / Task / Sub \\(agent ${deep}\\): waiting on the user's answer to a question: .*\\.\\n`),
  );
}, 30_000);

test("what closed isn't waiting on anyone", async () => {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  await s.ask(worker, "reply with keep going?");
  await s.agents.end(worker);
  const reply = await s.ask(manager, "status?");
  expect(reply).toContain(`(agent ${worker}) closed (ended)`);
  expect(reply).not.toContain("waiting on");
}, 30_000);

test("the cursor holds when the briefed prompt is refused", async () => {
  let hold: { started: () => void; release: Promise<void> } | undefined;
  const s = makeServer(undefined, undefined, async (p) => {
    if (hold) {
      hold.started();
      await hold.release;
    }
    return `summary of ${p.split("\n").at(-1)}`;
  });
  const { top, lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  let release = () => {};
  const started = new Promise<void>((started) => {
    hold = { started, release: new Promise<void>((r) => (release = r)) };
  });
  // The worker's turn has the manager's briefing written ahead, which takes a while.
  await s.ask(worker, "hello");
  await started;
  // A message from another agent waits for the briefing; another prompt is refused at once meanwhile.
  s.chain.send({ to: manager, from: null, kind: "message", text: "first" });
  expect((await s.prompt(manager, "second")).status).toBe(409);
  // The agent process dies meanwhile (the worker crashes it), so the briefed prompt is refused.
  expect((await s.prompt(worker, "crash")).status).toBe(202);
  await until(() => s.state(manager) === "dead", "the crash");
  hold = undefined;
  release();
  // Its changes are still news: they come with the next prompt, once the crashed space agent is restarted.
  expect((await s.call(`/spaces/${top.id}/agent/restart`, { method: "POST" })).status).toBe(200);
  const prompt = await until(
    async () =>
      (await s.activityOf(manager)).find((e) => e.type === "prompt" && e.text.includes("Meatspace briefing")) as
        | { text: string }
        | undefined,
    "the briefed prompt",
  );
  expect(prompt.text).toContain("crashed (agent connection closed)");
}, 30_000);

test("branch summaries are cached until something under them changes, and any agent can read any branch", async () => {
  const calls: string[] = [];
  const s = makeServer(
    undefined,
    undefined,
    async (p) => {
      // Briefings aren't branch summaries.
      if (!p.startsWith("You brief")) calls.push(p);
      return `summary ${calls.length}`;
    },
    undefined,
    { describeIdle: false },
  );
  const { top, lead, worker } = await s.spaceTeam();
  const other = await s.createSpace("Other");

  // Nothing has happened in Other yet.
  expect((await s.result(worker, "branch_summary", { spaceId: other.id })).summary).toBe(
    "No activity in this branch yet.",
  );
  const outsider = await s.startSpace(other);
  await s.ask(outsider, "hello");
  const first = await s.result(worker, "branch_summary", { spaceId: other.id });
  // One agent and nothing else: its summary is the branch's, with one run.
  expect(first.summary).toMatch(/^summary \d+$/);
  const runs = calls.length;
  expect(await s.result(lead, "branch_summary", { spaceId: other.id })).toEqual(first);
  expect(calls.length).toBe(runs);

  // Team has two agents with activity, so its summary combines theirs. (Read from outside Team, as
  // a reader's own turn is activity in its branch.)
  const team = await s.result(outsider, "branch_summary", { spaceId: top.id });
  expect(calls.at(-1)).toMatch(/^You combine summaries/);
  expect(calls.at(-1)).toContain("### Space Team / Task");
  expect(await s.result(outsider, "branch_summary", { spaceId: top.id })).toEqual(team);

  // A change under Other is summarized afresh.
  await s.ask(outsider, "more");
  const before = calls.length;
  expect((await s.result(worker, "branch_summary", { spaceId: other.id })).summary).not.toBe(first.summary);
  expect(calls.length).toBe(before + 1);
  expect((await s.tool(worker, "branch_summary", { spaceId: "nope" })).result.isError).toBe(true);
}, 30_000);

test("a session's summary rolls: a refresh gets the previous summary and only the new events", async () => {
  const calls: string[] = [];
  const s = makeServer(
    undefined,
    undefined,
    async (p) => {
      calls.push(p);
      return `summary ${calls.length}`;
    },
    undefined,
    { describeIdle: false },
  );
  const { task, worker } = await s.spaceTeam();
  calls.length = 0;
  await s.ask(worker, "first words");
  const summary = () => s.summaries.space(task.id);
  expect(await summary()).toBe("summary 1");
  expect(calls[0]).not.toContain("Summary so far");
  expect(calls[0]).toContain("prompted: hi");
  expect(calls[0]).toContain("prompted: first words");

  await s.ask(worker, "second words");
  expect(await summary()).toBe("summary 2");
  expect(calls[1]).toContain("Summary so far:\nsummary 1\n");
  expect(calls[1]).toContain("prompted: second words");
  expect(calls[1]).not.toContain("first words");

  // Nothing new: the cache is used.
  expect(await summary()).toBe("summary 2");
  expect(calls).toHaveLength(2);
}, 30_000);

test("a first summary of a long log is folded in parts that fit the summarizer's input, dropping nothing", async () => {
  const calls: string[] = [];
  const inputChars = 1500;
  const s = makeServer(
    undefined,
    undefined,
    async (p) => {
      calls.push(p);
      return `summary ${calls.length}`;
    },
    inputChars,
    { describeIdle: false },
  );
  const { task, worker } = await s.spaceTeam();
  calls.length = 0;
  const words = Array.from({ length: 12 }, (_, i) => `message number ${i} ${"x".repeat(100)}`);
  for (const w of words) await s.ask(worker, w);
  expect(await s.summaries.space(task.id)).toBe(`summary ${calls.length}`);
  expect(calls.length).toBeGreaterThan(1);
  for (const p of calls) expect(p.length).toBeLessThanOrEqual(inputChars);
  for (const [i, p] of calls.slice(1).entries()) expect(p).toContain(`Summary so far:\nsummary ${i + 1}\n`);
  // Every prompt is in exactly one part.
  for (const w of words) expect(calls.filter((p) => p.includes(`prompted: ${w}`))).toHaveLength(1);
}, 30_000);

test("concurrent reads of a summary share one run", async () => {
  let runs = 0;
  const s = makeServer(
    undefined,
    undefined,
    async () => {
      runs++;
      await new Promise((r) => setTimeout(r, 100));
      return "slow summary";
    },
    undefined,
    { describeIdle: false },
  );
  const { task, worker } = await s.spaceTeam();
  await s.ask(worker, "hello");
  const before = runs;
  const reads = await Promise.all([1, 2, 3].map(() => s.summaries.space(task.id)));
  expect(reads).toEqual(["slow summary", "slow summary", "slow summary"]);
  expect(runs).toBe(before + 1);
}, 30_000);

test("a summary's prompts carry no session ids, and log times aren't UTC ISO stamps", async () => {
  const prompts: string[] = [];
  const s = makeServer(undefined, undefined, async (prompt) => {
    prompts.push(prompt);
    return "summary";
  });
  const { task, worker } = await s.spaceTeam();
  await s.ask(worker, "hello");
  prompts.length = 0;
  await s.summaries.space(task.id);
  // People read it.
  expect(prompts.join("\n")).not.toContain(worker);
  expect(prompts.join("\n")).not.toMatch(/\d{4}-\d\d-\d\dT/);
});

const fake = fileURLToPath(new URL("testing/fake-summarizer.ts", import.meta.url));
const settings = { model: "haiku", codexModel: "c", timeoutSeconds: 20, concurrency: 2, contextTokens: 200_000 };
const nodeFake = [process.execPath, "--import", import.meta.resolve("tsx"), fake];

test("the command summarizer writes the prompt to the command and reads its reply", async () => {
  const summarize = commandSummarizer(() => ({ ...settings, command: nodeFake }), tmpdir());
  expect(await summarize("Log:\nsaid: hi")).toMatch(/^fake session summary \(haiku\) of: .*said: hi$/);
  await expect(summarize("FAIL_SUMMARY")).rejects.toThrow(/exited with 3: fake summarizer: told to fail/);
  await expect(
    commandSummarizer(() => ({ ...settings, command: ["no-such-summarizer-command"] }), tmpdir())("hi"),
  ).rejects.toThrow(/can't run/);
}, 30_000);

test("the command summarizer stops a run that takes too long, and runs at most `concurrency` at once", async () => {
  const slow = commandSummarizer(
    () => ({ ...settings, timeoutSeconds: 0.2, command: ["sh", "-c", "sleep 5"] }),
    tmpdir(),
  );
  await expect(slow("hi")).rejects.toThrow(/stopped/);
  const one = commandSummarizer(
    () => ({ ...settings, concurrency: 1, command: ["sh", "-c", "sleep 0.3; cat", "sh"] }),
    tmpdir(),
  );
  const started = Date.now();
  expect(await Promise.all([one("a"), one("b"), one("c")])).toEqual(["a", "b", "c"]);
  expect(Date.now() - started).toBeGreaterThanOrEqual(900);
}, 30_000);

test("a turn Claude Code starts itself gets the pending briefing from the turn-start hook, once; a prompt's turn doesn't", async () => {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  await s.ask(worker, "hello");
  await s.idle(manager);
  const text = await s.agents.autonomousBriefing(manager);
  expect(text).toMatch(/^\[Meatspace briefing /);
  // Taken, so the next prompt and the next hook have nothing pending.
  expect(await s.agents.autonomousBriefing(manager)).toBeUndefined();
  expect(briefed(await s.ask(manager, "status?"))).toBe(false);

  // A turn of our prompt carries (or skips) the briefing itself: the hook for it adds nothing.
  await s.ask(worker, "hello again");
  expect((await s.prompt(manager, "wait", { skipBriefing: true })).status).toBe(202);
  await until(() => s.agents.get(manager)?.state === "running", "the turn runs");
  expect(await s.agents.autonomousBriefing(manager)).toBeUndefined();
  await s.agents.cancel(manager);
  await s.idle(manager);
  expect(await s.agents.autonomousBriefing(manager)).toMatch(/^\[Meatspace briefing /);
}, 30_000);

test("a turn Claude Code starts itself doesn't wait long for its briefing's summary: it goes on with the facts", async () => {
  let stuck = false;
  const summarize = (prompt: string) =>
    stuck ? new Promise<string>(() => undefined) : Promise.resolve(`summary of ${prompt.split("\n").at(-1)}`);
  const s = makeServer(undefined, undefined, summarize, undefined, { summaryWaitMs: 200 });
  const { lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  await s.ask(worker, "hello");
  await s.idle(manager);
  stuck = true;
  const text = await s.agents.autonomousBriefing(manager);
  expect(text).toMatch(/^\[Meatspace briefing /);
  expect(text).toContain("couldn't write a summary");
}, 30_000);

test("a turn that only its hook told of is no news to the space's manager", async () => {
  const s = makeServer();
  const { lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  await s.ask(worker, "reply with keep going?");
  expect(briefed(await s.ask(manager, "status?"))).toBe(true);
  await s.agents.autonomousBriefing(worker);
  s.agents.autonomousTurnStopped(worker);
  expect((await s.activityOf(worker)).slice(-4, -2).map((e) => e.type)).toEqual(["own_turn", "turn_over"]);
  expect(briefed(await s.ask(manager, "and now?"))).toBe(false);
}, 30_000);

test("the pending briefing the composer shows is written, so the user's next message carries it", async () => {
  const s = makeServer();
  const { top, lead: manager, worker } = await s.spaceTeam();
  await s.ask(manager, "hi");
  await s.ask(worker, "do the thing");
  const shown = await s.call(`/spaces/${top.id}/agent/briefing`);
  expect(await shown.json()).toMatchObject({ agents: 1 });
  await until(async () => (await s.activityOf(worker)).length > 0, "worker");
  await new Promise((r) => setTimeout(r, 500));
  const res = await s.prompt(manager, "now");
  expect(res.status).toBe(202);
  await s.idle(manager);
  const prompt = (await s.activityOf(manager)).findLast((e) => e.type === "prompt") as { text: string };
  expect(prompt.text).toContain("Meatspace briefing");
}, 30_000);

test("a message sent before its briefing is written goes at once with the plain facts, and the chip clears", async () => {
  // The summarizer never answers, so the briefing can't be written in time.
  const s = makeServer(undefined, undefined, () => new Promise<string>(() => {}));
  const { top, lead: manager, worker } = await s.spaceTeam();
  await s.ask(worker, "do the thing");
  expect((await s.prompt(manager, "hi")).status).toBe(202);
  await s.idle(manager);
  expect((await s.prompt(worker, "more")).status).toBe(202);
  await s.idle(worker);
  expect((await s.prompt(manager, "status?")).status).toBe(202);
  await s.idle(manager);
  const prompt = (await s.activityOf(manager)).findLast((e) => e.type === "prompt") as { text: string };
  expect(prompt.text).toContain("Meatspace briefing");
  expect(prompt.text).toContain("it took too long");
  expect(await (await s.call(`/spaces/${top.id}/agent/briefing`)).json()).toBeNull();
}, 30_000);

test("the briefing the chip shows can be read before it's sent, and the next message carries that one", async () => {
  const s = makeServer();
  const { top, lead: manager, worker } = await s.spaceTeam();
  await s.ask(worker, "do the thing");
  const read = async () => (await s.call(`/spaces/${top.id}/agent/briefing/text`)).json() as Promise<{ text: string }>;
  const { text } = await read();
  expect(text).toContain("Meatspace briefing");
  // Looking again is the same briefing, and it's still pending.
  expect((await read()).text).toBe(text);
  expect(await (await s.call(`/spaces/${top.id}/agent/briefing`)).json()).not.toBeNull();
  expect((await s.prompt(manager, "status?")).status).toBe(202);
  await s.idle(manager);
  const prompt = (await s.activityOf(manager)).findLast((e) => e.type === "prompt") as { text: string };
  expect(prompt.text).toContain(text);
}, 30_000);
