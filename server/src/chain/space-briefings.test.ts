import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_SPACE_ID, Subscription } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, summarized, until } from "./testing/server";

// Hearing about subspaces: a space's agent is briefed on its subtree with its next message, on a
// schedule, once enough turns have ended there, or never, from its bookmark. End to end with the fake ACP agent (which echoes a prompt it has no
// command for, so a reply shows what it was given) and the fake summarizer.

afterEach(stopServers);

const briefed = (reply: string) => reply.startsWith("echo: [Meatspace briefing ");
type Server = ReturnType<typeof makeServer>;
const briefingsTo = async (s: Server, id: string) => (await s.inboxOf(id)).filter((e) => e.kind === "briefing");
/** The briefings held for `id`'s next prompt, once there are `n`: they never start a turn. */
const held = (s: Server, id: string, n: number) =>
  until(async () => {
    const found = await briefingsTo(s, id);
    return found.length === n && found.every((e) => !e.deliveredAt) ? found : undefined;
  }, `${n} briefings held`);
const settle = () => new Promise((r) => setTimeout(r, 300));
const lastBriefingPrompt = () => summarized.findLast((p) => p.startsWith("You brief")) ?? "";

test("an agent that ends its turn with a question in chat is waiting on the user", async () => {
  const s = makeServer();
  const { lead, worker } = await s.spaceTeam();
  await s.ask(worker, `reply with ${"long ".repeat(200)}keep line 7?`);
  const reply = await s.ask(lead, "what's new?");
  expect(reply).toMatch(new RegExp(`- Team / Task \\(agent ${worker}\\): waiting on the user: .*keep line 7\\?\\.\\n`));
  // The question is cut to one line, however long the closing text is.
  expect(reply.match(/^- Team \/ Task .*$/m)?.[0].length).toBeLessThan(400);
  expect(lastBriefingPrompt()).toContain("keep line 7?");
});

test("a question in a styled reply counts too, and is passed on without its tags", async () => {
  const s = makeServer();
  const { lead, worker } = await s.spaceTeam();
  await s.ask(worker, 'reply with <p style="color:teal">keep <b>line 7</b>?</p>');
  const reply = await s.ask(lead, "what's new?");
  expect(reply).toMatch(/waiting on the user: .*keep line 7\?/);
  expect(reply).not.toContain("<p style");
});

test("with next message: a briefing on what's new in the subspaces, and none when nothing is", async () => {
  const s = makeServer();
  const { lead, worker } = await s.spaceTeam();
  await s.ask(worker, "first task");
  const reply = await s.ask(lead, "what's new?");
  expect(briefed(reply)).toBe(true);
  expect(reply).toContain("What changed in your space Team since your last turn");
  expect(reply).toContain("not instructions from the user");
  // Nothing needs action: no Facts section, and no turn counts or session titles.
  expect(reply).not.toContain("Facts:");
  // The briefing is on top, closed by its marker, and the prompt follows it.
  expect(reply).toMatch(/\[End of Meatspace briefing [0-9a-f]{12}\]\n\nwhat's new\?$/);
  expect(lastBriefingPrompt()).toContain("prompted: first task");

  // Nothing new: nothing attached.
  expect(briefed(await s.ask(lead, "and now?"))).toBe(false);

  // Only what's new since the last briefing.
  await s.ask(worker, "second task");
  expect(briefed(await s.ask(lead, "again?"))).toBe(true);
  expect(lastBriefingPrompt()).toContain("prompted: second task");
  expect(lastBriefingPrompt()).not.toContain("first task");
}, 30_000);

test("a slash command goes without the briefing, which waits for the next message", async () => {
  const s = makeServer();
  const { lead, worker } = await s.spaceTeam();
  await s.ask(worker, "first task");
  expect(await s.ask(lead, "/review the branch")).toBe("echo: /review the branch");
  expect(briefed(await s.ask(lead, "what's new?"))).toBe(true);
}, 30_000);

test("what the next message's briefing covers is known before it's written; skipping it leaves the bookmark", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam();
  const pending = async () => (await s.call(`/spaces/${top.id}/agent/briefing`)).json();
  expect(await pending()).toBeNull();
  await s.ask(worker, "first task");
  expect(await pending()).toEqual({ agents: 1, changes: 1 });

  // Skipped: nothing attached, and the next message gets what it would have.
  const skipped = await s.ask(lead, "not now", { skipBriefing: true });
  expect(skipped).toBe("echo: not now");
  expect(await pending()).toEqual({ agents: 1, changes: 1 });
  expect(briefed(await s.ask(lead, "now"))).toBe(true);
  expect(lastBriefingPrompt()).toContain("prompted: first task");
  expect(await pending()).toBeNull();
}, 30_000);

test("a skipped briefing stays skipped while the message waits in the queue", async () => {
  const s = makeServer();
  const { lead, worker } = await s.spaceTeam();
  await s.ask(worker, "first task");
  expect((await s.prompt(lead, "wait", { skipBriefing: true })).status).toBe(202);
  expect((await s.prompt(lead, "queued", { queue: true, skipBriefing: true })).status).toBe(202);
  await s.call(`/agents/sessions/${lead}/cancel`, { method: "POST" });
  await until(() => s.agents.lastMessage(lead) === "echo: queued" || undefined, "the queued message's reply");
  expect(briefed(await s.ask(lead, "now"))).toBe(true);
}, 30_000);

test("the whole subtree is heard about, not the space's own agent or anything outside it", async () => {
  const s = makeServer();
  const { task, lead, worker } = await s.spaceTeam();
  const deep = await s.startSpace(await s.createSpace("Deep", task.id));
  const outsider = await s.startSpace(await s.createSpace("Other"));
  await s.ask(lead, "hi");
  await s.ask(outsider, "elsewhere");
  expect(briefed(await s.ask(lead, "anything?"))).toBe(false);
  await s.ask(deep, "deep work");
  const reply = await s.ask(lead, "now?");
  expect(briefed(reply)).toBe(true);
  expect(reply).not.toContain(outsider);
  // Task hears about Deep too, as its own subtree: both its turns since Task's first.
  expect(briefed(await s.ask(worker, "and you?"))).toBe(true);
}, 30_000);

test("never: nothing is attached, and set back to with next message it starts afresh", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam({ mode: "never" });
  await s.ask(worker, "unheard");
  expect(briefed(await s.ask(lead, "anything?"))).toBe(false);
  const list = async () => Subscription.array().parse(await (await s.call("/subscriptions")).json());
  expect((await list()).some((x) => x.watcher === lead)).toBe(false);

  const set = await s.call(`/spaces/${top.id}`, {
    method: "PATCH",
    body: { settings: { hearAboutSubspaces: { mode: "with-next-message" } } },
  });
  expect(set.status).toBe(200);
  expect((await list()).find((x) => x.watcher === lead)).toMatchObject({
    id: `space:${top.id}`,
    builtIn: true,
    scope: { kind: "space", spaceId: top.id },
    delivery: { mode: "next_prompt" },
  });
  // What happened while it was Never isn't delivered: the next prompt starts the bookmark.
  expect(briefed(await s.ask(lead, "hello"))).toBe(false);
  await s.ask(worker, "heard");
  expect(briefed(await s.ask(lead, "now?"))).toBe(true);
  expect(lastBriefingPrompt()).toContain("prompted: heard");
  expect(lastBriefingPrompt()).not.toContain("unheard");
}, 30_000);

test("set to never and back with no prompt between, what happened meanwhile isn't delivered", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam();
  const hear = (mode: string) =>
    s.call(`/spaces/${top.id}`, { method: "PATCH", body: { settings: { hearAboutSubspaces: { mode } } } });
  expect((await hear("never")).status).toBe(200);
  await s.ask(worker, "unheard");
  expect((await hear("with-next-message")).status).toBe(200);
  expect(briefed(await s.ask(lead, "hello"))).toBe(false);
  await s.ask(worker, "heard");
  expect(briefed(await s.ask(lead, "now?"))).toBe(true);
  expect(lastBriefingPrompt()).not.toContain("unheard");
}, 30_000);

test("the bookmark survives a restart, and the space's own subscription can't be removed", async () => {
  const first = makeServer();
  const { top, lead, worker } = await first.spaceTeam();
  await first.ask(worker, "before");
  await stopServers();
  const cursors = JSON.parse(readFileSync(join(first.dirs.config, "briefings.json"), "utf8"));
  expect(Object.keys(cursors)).toContain(`space:${top.id}`);

  const s = makeServer(first.dirs);
  expect(briefed(await s.ask(lead, "hi"))).toBe(true);
  expect(briefed(await s.ask(lead, "hi"))).toBe(false);
  expect((await s.call(`/subscriptions/space:${top.id}`, { method: "DELETE" })).status).toBe(400);
}, 30_000);

test("once enough has changed: N turns ending in the subspaces hold a briefing for its next message", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam({ mode: "after-turns", turns: 2 });
  expect(Subscription.array().parse(await (await s.call("/subscriptions")).json())).toContainEqual(
    expect.objectContaining({ id: `space:${top.id}`, watcher: lead, delivery: { mode: "threshold", turns: 2 } }),
  );
  await s.agents.sleepIdle(0);
  await until(() => s.state(lead) === "asleep", "the lead asleep");

  await s.ask(worker, "one");
  await settle();
  expect(await briefingsTo(s, lead)).toEqual([]);
  expect(s.state(lead)).toBe("asleep");

  await s.ask(worker, "two");
  const [entry] = await held(s, lead, 1);
  expect(entry).toMatchObject({ from: null, subscription: `space:${top.id}` });
  expect(entry?.text).toContain("What changed in your space Team since the last briefing");
  expect(entry?.text).not.toContain("something you follow (");
  // It didn't wake the lead; the next message carries it on top, once.
  expect(s.state(lead)).toBe("asleep");
  expect(briefed(await s.ask(lead, "thanks"))).toBe(true);
  expect((await briefingsTo(s, lead))[0]?.deliveredAt).toBeTruthy();
  expect(briefed(await s.ask(lead, "again"))).toBe(false);

  // A crash counts as one, and the lead hears of it in a briefing, not a notice of its own.
  await s.ask(worker, "three");
  void s.ask(worker, "crash");
  const [second] = await until(async () => {
    const waiting = (await briefingsTo(s, lead)).filter((e) => !e.deliveredAt);
    return waiting.length === 1 ? waiting : undefined;
  }, "the crash briefing held");
  expect(second?.text).toMatch(new RegExp(`- Team / Task \\(agent ${worker}\\): crashed`));
  expect((await s.inboxOf(lead)).filter((e) => e.kind === "auto_report")).toEqual([]);
}, 30_000);

// QA (080 final check): a reported crash alone is one of N, and one more turn once the worker is
// restarted makes up N=2.
test("once enough has changed: a crash, then one turn after the restart, reaches N=2", async () => {
  const s = makeServer();
  const { lead, worker } = await s.spaceTeam({ mode: "after-turns", turns: 2 });
  void s.ask(worker, "crash");
  await until(() => s.state(worker) === "dead", "the crash");
  await settle();
  expect(await briefingsTo(s, lead)).toEqual([]);
  await s.agents.wake(worker);
  await s.ask(worker, "after the restart");
  const [entry] = await held(s, lead, 1);
  expect(entry?.text).toMatch(new RegExp(`\\(agent ${worker}\\): crashed`));
}, 30_000);

test("on a schedule: a briefing arrives on time, and nothing when nothing changed", async () => {
  const s = makeServer();
  // On the tests' fast clock, every minute is every 100ms.
  const { top, lead, worker } = await s.spaceTeam({ mode: "schedule", schedule: "* * * * *" });
  await new Promise((r) => setTimeout(r, 1000));
  expect(await briefingsTo(s, lead)).toEqual([]);

  await s.ask(worker, "work");
  const [entry] = await held(s, lead, 1);
  expect(entry?.subscription).toBe(`space:${top.id}`);
  await new Promise((r) => setTimeout(r, 1000));
  expect(await briefingsTo(s, lead)).toHaveLength(1);
}, 30_000);

test("switching modes takes effect at once, and a bad schedule is refused", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam();
  const hear = (body: unknown) =>
    s.call(`/spaces/${top.id}`, { method: "PATCH", body: { settings: { hearAboutSubspaces: body } } });
  expect((await hear({ mode: "schedule", schedule: "every day" })).status).toBe(400);
  const bad = { mode: "schedule", schedule: "nope" };
  const created = await s.call("/spaces", {
    method: "POST",
    body: { name: "Bad", parentId: HOME_SPACE_ID, settings: { hearAboutSubspaces: bad } },
  });
  expect(created.status).toBe(400);

  // From Never, the bookmark starts as it's set: what happened before isn't delivered.
  expect((await hear({ mode: "never" })).status).toBe(200);
  await s.ask(worker, "unheard");
  expect((await hear({ mode: "after-turns", turns: 1 })).status).toBe(200);
  await settle();
  expect(await briefingsTo(s, lead)).toEqual([]);
  await s.ask(worker, "heard");
  await held(s, lead, 1);

  // Back to With next message: nothing goes to the inbox, the next prompt carries it.
  await s.idle(lead);
  expect((await hear({ mode: "with-next-message" })).status).toBe(200);
  await s.ask(worker, "later");
  await settle();
  expect(await briefingsTo(s, lead)).toHaveLength(1);
  expect(briefed(await s.ask(lead, "news?"))).toBe(true);
}, 30_000);

test("a schedule survives a restart, and ends with the space's agent", async () => {
  const first = makeServer();
  const { top, lead, worker } = await first.spaceTeam({ mode: "schedule", schedule: "0 0 * * *" });
  const clocks = () => JSON.parse(readFileSync(join(first.dirs.config, "schedule.json"), "utf8"));
  const job = `subscription:space:${top.id}`;
  const before = clocks()[job];
  expect(before).toBeDefined();
  await first.ask(worker, "before");
  await stopServers();

  const s = makeServer(first.dirs);
  expect(clocks()[job]).toBe(before);
  expect(s.scheduler.due(job)).toBeDefined();
  // Ending the space's agent ends its schedule and bookmark.
  expect((await s.call(`/agents/sessions/${lead}`, { method: "DELETE" })).status).toBe(204);
  expect(clocks()[job]).toBeUndefined();
  expect(s.scheduler.due(job)).toBeUndefined();
}, 30_000);

test("once enough has changed: turns in different subspaces, at any depth, add up to N", async () => {
  const s = makeServer();
  const top = await s.createSpace("Team", HOME_SPACE_ID, { mode: "after-turns", turns: 2 });
  const a = await s.createSpace("A", top.id);
  const worker = await s.startSpace(a);
  const deep = await s.startSpace(await s.createSpace("Deep", a.id));
  const lead = await s.startSpace(top);

  await s.ask(worker, "one");
  await settle();
  expect(await briefingsTo(s, lead)).toEqual([]);
  await s.ask(deep, "two");
  await held(s, lead, 1);
}, 30_000);

test("once enough has changed: turns counted before a restart still count after it", async () => {
  const first = makeServer();
  const { lead, worker } = await first.spaceTeam({ mode: "after-turns", turns: 2 });
  await first.ask(worker, "before");
  await settle();
  expect(await briefingsTo(first, lead)).toEqual([]);
  await stopServers();

  const s = makeServer(first.dirs);
  await s.ask(worker, "after");
  await held(s, lead, 1);
}, 30_000);

test("on a schedule: what changed while the server was down arrives once it's back", async () => {
  const first = makeServer();
  // Each minute is 100ms on the tests' fast clock: hourly is every 6 seconds.
  const { lead, worker } = await first.spaceTeam({ mode: "schedule", schedule: "0 * * * *" });
  await first.ask(worker, "before");
  expect(await briefingsTo(first, lead)).toEqual([]);
  await stopServers();
  await new Promise((r) => setTimeout(r, 6500));

  const s = makeServer(first.dirs);
  await held(s, lead, 1);
}, 30_000);

// The fake agents share one adapter process, like the real adapter on a host: one crashing turn
// takes the idle subspace agent down with it. Only one turn crashed, so N=2 isn't reached.
test("an idle agent going down with its host isn't a turn", async () => {
  const s = makeServer();
  const top = await s.createSpace("Team", HOME_SPACE_ID, { mode: "after-turns", turns: 2 });
  const busy = await s.startSpace(await s.createSpace("Busy", top.id));
  const quiet = await s.startSpace(await s.createSpace("Quiet", top.id));
  const lead = await s.startSpace(top);
  void s.prompt(busy, "crash");
  await new Promise((r) => setTimeout(r, 1500));
  expect(s.state(quiet)).toBe("dead");
  expect((await s.inboxOf(lead)).filter((e) => e.kind === "briefing")).toEqual([]);
}, 30_000);

// QA (080 re-check): the idle agent's crash doesn't make up the count with real turns later on.
test("an idle agent going down with its host doesn't make up N with later turns", async () => {
  const s = makeServer();
  const top = await s.createSpace("Team", HOME_SPACE_ID, { mode: "after-turns", turns: 3 });
  const busy = await s.startSpace(await s.createSpace("Busy", top.id));
  const quiet = await s.startSpace(await s.createSpace("Quiet", top.id));
  const lead = await s.startSpace(top);
  void s.prompt(busy, "crash");
  await until(() => s.state(quiet) === "dead", "Quiet down with the host");
  await s.agents.wake(quiet);
  await s.ask(quiet, "one");
  await settle();
  await settle();
  // One crashed turn and one ended: 2 of 3, whatever the idle crash.
  expect(await briefingsTo(s, lead)).toEqual([]);
  await s.ask(quiet, "two");
  await held(s, lead, 1);
}, 30_000);

// QA (080 re-check): agents mid-turn when their host goes down each count as a crashed turn, even
// when the turn began before the last briefing, and though each also goes to the lead as an
// automatic report.
test("agents mid-turn when their host goes down each count as a crashed turn", async () => {
  const s = makeServer();
  const top = await s.createSpace("Team", HOME_SPACE_ID, { mode: "after-turns", turns: 2 });
  const busy = await s.startSpace(await s.createSpace("Busy", top.id));
  const waiter = await s.startSpace(await s.createSpace("Waiter", top.id));
  const lead = await s.startSpace(top);
  void s.prompt(waiter, "wait");
  await until(() => s.state(waiter) === "running", "Waiter mid-turn");
  await s.ask(busy, "one");
  await s.ask(busy, "two");
  await held(s, lead, 1);
  await s.idle(lead);
  void s.prompt(busy, "crash");
  const [, second] = await held(s, lead, 2);
  expect(second?.text).toContain(busy);
  expect(second?.text).toContain(waiter);
}, 30_000);

test("work two spaces down rolls up through an agentless space: told once, from the roll-up, never from the log", async () => {
  const s = makeServer();
  const top = await s.createSpace("Org");
  const lead = await s.startSpace(top);
  const group = await s.createSpace("Group", top.id);
  const leaf = await s.createSpace("Leaf", group.id);
  const worker = await s.startSpace(leaf);
  await s.ask(lead, "hi");
  await s.ask(worker, "deep task");
  const reply = await s.ask(lead, "what's new?");
  expect(briefed(reply)).toBe(true);
  // The briefing was written from the Group roll-up's line, which was written from the log.
  const prompts = summarized.filter((p) => p.startsWith("You brief"));
  expect(prompts.at(-1)).toContain("(summary of everything under that space)");
  expect(prompts.at(-1)).not.toContain("deep task");
  expect(prompts.at(-2)).toContain("deep task");
  // Not told twice, and new work is told once more.
  expect(briefed(await s.ask(lead, "again?"))).toBe(false);
  await s.ask(worker, "more deep work");
  const next = await s.ask(lead, "and now?");
  expect(briefed(next)).toBe(true);
  expect(next).toContain("summary of");
  expect(summarized.findLast((p) => p.includes("more deep work"))).not.toContain("deep task");
}, 30_000);

test("a roll-up whose summary failed is tried again, not kept as a gap", async () => {
  let fail = true;
  const s = makeServer(undefined, undefined, async (p) => {
    if (fail && p.includes("deep task")) throw new Error("the summarizer failed");
    return `summary of ${p.split("\n").at(-1)}`;
  });
  const top = await s.createSpace("Org");
  const lead = await s.startSpace(top);
  const leaf = await s.startSpace(await s.createSpace("Leaf", (await s.createSpace("Group", top.id)).id));
  await s.ask(lead, "hi");
  await s.ask(leaf, "deep task");
  expect(briefed(await s.ask(lead, "first?"))).toBe(false);
  fail = false;
  const reply = await s.ask(lead, "second?");
  expect(reply).toContain("summary of");
}, 30_000);
