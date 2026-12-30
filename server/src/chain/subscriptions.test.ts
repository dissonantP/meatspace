import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_SPACE_ID, type InboxEntry, Space, Subscription, SubscriptionList } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "./testing/server";

// Subscriptions end to end with the fake ACP agent (which echoes a prompt it has no command for)
// and the fake summarizer.

afterEach(stopServers);

const briefed = (reply: string) => reply.startsWith("echo: [Meatspace briefing ");

type Server = ReturnType<typeof makeServer>;

const subscribe = async (s: Server, body: unknown) => {
  const res = await s.call("/subscriptions", { method: "POST", body });
  expect(res.status, await res.clone().text()).toBe(201);
  return Subscription.parse(await res.json());
};
const list = async (s: Server) => SubscriptionList.parse(await (await s.call("/subscriptions")).json());
/** A space under `parentId` whose agent starts from `role` (or the default), started; returns its agent's id. */
const startAs = async (s: Server, name: string, parentId: string, role?: string) => {
  const res = await s.call("/spaces", { method: "POST", body: { name, parentId, settings: role ? { role } : {} } });
  expect(res.status, await res.clone().text()).toBe(201);
  return s.startSpace(Space.parse(await res.json()));
};
const briefingsTo = async (s: Server, id: string) =>
  (await s.inboxOf(id)).filter((e: InboxEntry) => e.kind === "briefing");

/** Two branches with a builder on each, a reviewer next to one, and a watcher in a space of its own. */
async function org(s: Server) {
  s.roles.create({ id: "builder", name: "Builder", description: "", prompt: "Build." });
  s.roles.create({ id: "reviewer", name: "Reviewer", description: "", prompt: "Review." });
  const eng = await s.createSpace("Eng");
  const b1 = await startAs(s, "API", eng.id, "builder");
  const b2 = await startAs(s, "Design", HOME_SPACE_ID, "builder");
  const reviewer = await startAs(s, "Review", eng.id, "reviewer");
  const watcher = await startAs(s, "Ops", HOME_SPACE_ID);
  return { eng, b1, b2, reviewer, watcher };
}

test("a role subscription briefs its watcher on that role's sessions across the tree", async () => {
  const s = makeServer();
  const o = await org(s);
  const sub = await subscribe(s, {
    watcher: o.watcher,
    scope: { kind: "role", roleId: "builder" },
    delivery: { mode: "next_prompt" },
  });
  // Made after the sessions started: nothing to tell yet.
  expect(briefed(await s.ask(o.watcher, "hi"))).toBe(false);
  await s.ask(o.reviewer, "hello");
  expect(briefed(await s.ask(o.watcher, "hi"))).toBe(false);

  await s.ask(o.b1, "hello");
  await s.ask(o.b2, "hello");
  const reply = await s.ask(o.watcher, "what's new?");
  expect(briefed(reply)).toBe(true);
  expect(reply).toContain(
    `for something you follow (${sub.id}) What changed in every builder session since your last turn`,
  );
  expect(reply).not.toContain("Facts:");
  expect(reply).not.toContain(o.reviewer);
  expect(briefed(await s.ask(o.watcher, "and now?"))).toBe(false);
}, 30_000);

test("a session subscription briefs on that session only", async () => {
  const s = makeServer();
  const o = await org(s);
  await subscribe(s, {
    watcher: o.watcher,
    scope: { kind: "session", sessionId: o.b2 },
    delivery: { mode: "next_prompt" },
  });
  await s.ask(o.b1, "hello");
  expect(briefed(await s.ask(o.watcher, "hi"))).toBe(false);
  await s.ask(o.b2, "hello");
  const reply = await s.ask(o.watcher, "hi");
  expect(reply).toContain("summary of");
  expect(reply).not.toContain(o.b1);
}, 30_000);

test("a threshold subscription wakes its watcher through the inbox once enough changes pile up", async () => {
  const s = makeServer();
  const o = await org(s);
  const sub = await subscribe(s, {
    watcher: o.watcher,
    scope: { kind: "space", spaceId: o.eng.id },
    delivery: { mode: "threshold", turns: 2 },
  });
  await s.agents.sleepIdle(0);
  await until(() => s.state(o.watcher) === "asleep", "the watcher asleep");

  await s.ask(o.b1, "one");
  // One change isn't enough.
  await new Promise((r) => setTimeout(r, 200));
  expect(await briefingsTo(s, o.watcher)).toEqual([]);
  expect(s.state(o.watcher)).toBe("asleep");

  await s.ask(o.reviewer, "two");
  const [entry] = await until(async () => {
    const found = await briefingsTo(s, o.watcher);
    return found.length ? found : undefined;
  }, "the briefing held");
  expect(entry).toMatchObject({ from: null, subscription: sub.id });
  expect(entry?.text).toContain(`What changed in space Eng since the last briefing`);
  // It didn't wake the watcher: the next message carries it.
  expect(s.state(o.watcher)).toBe("asleep");
  expect(entry?.deliveredAt).toBeUndefined();
  expect(briefed(await s.ask(o.watcher, "hi"))).toBe(true);

  // The cursor moved: one more change isn't enough again.
  await s.ask(o.b1, "three");
  await new Promise((r) => setTimeout(r, 200));
  expect(await briefingsTo(s, o.watcher)).toHaveLength(1);
}, 30_000);

test("a scheduled subscription posts a briefing to the inbox only when something changed", async () => {
  const s = makeServer();
  const o = await org(s);
  const sub = await subscribe(s, {
    watcher: o.watcher,
    scope: { kind: "role", roleId: "builder" },
    delivery: { mode: "schedule", schedule: "* * * * *" },
  });
  // Nothing changed: a few runs post nothing.
  await new Promise((r) => setTimeout(r, 1000));
  expect(await briefingsTo(s, o.watcher)).toEqual([]);

  await s.agents.sleepIdle(0);
  await until(() => s.state(o.watcher) === "asleep", "the watcher asleep");
  await s.ask(o.b2, "hello");
  const [entry] = await until(async () => {
    const found = await briefingsTo(s, o.watcher);
    return found.length ? found : undefined;
  }, "the scheduled briefing held");
  expect(entry?.subscription).toBe(sub.id);
  await new Promise((r) => setTimeout(r, 1000));
  expect(await briefingsTo(s, o.watcher)).toHaveLength(1);
}, 30_000);

test("each subscription has its own cursor, and a space's agent keeps its built-in one", async () => {
  const s = makeServer();
  const { top, task, lead: manager, worker } = await s.spaceTeam();
  const extra = await subscribe(s, {
    watcher: manager,
    scope: { kind: "session", sessionId: worker },
    delivery: { mode: "threshold", turns: 1 },
  });
  expect((await list(s)).map((x) => x.id)).toEqual(
    expect.arrayContaining([`space:${task.id}`, `space:${top.id}`, extra.id]),
  );
  expect((await list(s)).find((x) => x.watcher === manager)).toMatchObject({
    builtIn: true,
    scope: { kind: "space", spaceId: top.id },
  });

  await s.ask(worker, "hello");
  // The threshold subscription posts and its cursor moves...
  await until(async () => (await briefingsTo(s, manager)).length, "the threshold briefing");
  // ...and the next prompt carries it with the built-in briefing, moving that cursor too.
  const reply = await s.ask(manager, "and now?");
  expect(reply.match(/\[Meatspace briefing /g)).toHaveLength(2);
  expect(briefed(await s.ask(manager, "and then?"))).toBe(false);

  // Removing the extra one leaves the built-in one working.
  expect((await s.call(`/subscriptions/${extra.id}`, { method: "DELETE" })).status).toBe(204);
  await s.ask(worker, "again");
  const again = await s.ask(manager, "now?");
  expect(briefed(again)).toBe(true);
  expect(again).toContain("What changed in your space Team since your last turn");
  expect(again).not.toContain("subscription");
  expect(await briefingsTo(s, manager)).toHaveLength(1);
}, 30_000);

test("subscriptions and their cursors survive a restart", async () => {
  const first = makeServer();
  const o = await org(first);
  const sub = await subscribe(first, {
    watcher: o.watcher,
    scope: { kind: "space", spaceId: o.eng.id },
    delivery: { mode: "next_prompt" },
  });
  const scheduled = await subscribe(first, {
    watcher: o.watcher,
    scope: { kind: "session", sessionId: o.b2 },
    delivery: { mode: "schedule", schedule: "* * * * *" },
  });
  // A clock that mustn't reset on a restart: a day long.
  const daily = await subscribe(first, {
    watcher: o.watcher,
    scope: { kind: "role", roleId: "builder" },
    delivery: { mode: "schedule", schedule: "0 0 * * *" },
  });
  await first.ask(o.b1, "before");
  const clocks = () => JSON.parse(readFileSync(join(first.dirs.config, "schedule.json"), "utf8"));
  const before = clocks();
  await stopServers();
  expect(clocks()).toEqual(before);

  const s = makeServer(first.dirs);
  expect((await list(s)).filter((x) => !x.builtIn).map((x) => x.id)).toEqual([sub.id, scheduled.id, daily.id]);
  expect(clocks()[`subscription:${daily.id}`]).toBe(before[`subscription:${daily.id}`]);
  // The change from before the restart is still news.
  const reply = await s.ask(o.watcher, "hi");
  expect(reply).toContain("summary of");
  expect(briefed(await s.ask(o.watcher, "hi"))).toBe(false);
  // The schedule runs again after the restart.
  await s.ask(o.b2, "after");
  await until(async () => (await briefingsTo(s, o.watcher)).length, "the scheduled briefing");
}, 30_000);

test("bad subscriptions are refused, and a built-in one can't be removed", async () => {
  const s = makeServer();
  const { top, lead: manager, worker } = await s.spaceTeam();
  const post = (body: unknown) => s.call("/subscriptions", { method: "POST", body });
  const next = { mode: "next_prompt" };
  expect(
    (await post({ watcher: "nobody", scope: { kind: "session", sessionId: worker }, delivery: next })).status,
  ).toBe(400);
  expect((await post({ watcher: manager, scope: { kind: "space", spaceId: "nope" }, delivery: next })).status).toBe(
    400,
  );
  expect(
    (await post({ watcher: manager, scope: { kind: "session", sessionId: "nobody" }, delivery: next })).status,
  ).toBe(400);
  expect(
    (await post({ watcher: manager, scope: { kind: "session", sessionId: manager }, delivery: next })).status,
  ).toBe(400);
  expect((await post({ watcher: manager, scope: { kind: "role", roleId: "Bad Role" }, delivery: next })).status).toBe(
    400,
  );
  const scope = { kind: "role", roleId: "x" };
  expect((await post({ watcher: manager, scope, delivery: { mode: "schedule", schedule: "every day" } })).status).toBe(
    400,
  );
  expect((await post({ watcher: manager, scope, delivery: { mode: "threshold", turns: 1.5 } })).status).toBe(400);
  expect((await s.call(`/subscriptions/space:${top.id}`, { method: "DELETE" })).status).toBe(400);
  expect((await s.call("/subscriptions/nope", { method: "DELETE" })).status).toBe(404);
}, 30_000);

test("watchers of each other don't wake each other for ever", async () => {
  const s = makeServer();
  const o = await org(s);
  const threshold = { mode: "threshold", turns: 1 };
  await subscribe(s, { watcher: o.watcher, scope: { kind: "session", sessionId: o.b1 }, delivery: threshold });
  await subscribe(s, { watcher: o.b1, scope: { kind: "session", sessionId: o.watcher }, delivery: threshold });
  await s.ask(o.b1, "hello");
  await until(async () => (await briefingsTo(s, o.watcher)).length, "the watcher briefed");
  await new Promise((r) => setTimeout(r, 500));
  // Held for the watcher's next prompt, which never starts: no news for b1.
  expect(await briefingsTo(s, o.b1)).toEqual([]);
  expect(await briefingsTo(s, o.watcher)).toHaveLength(1);
}, 30_000);

test("an agent that ends takes its follows, its followers and its inbox with it", async () => {
  const s = makeServer();
  const o = await org(s);
  const mine = await subscribe(s, {
    watcher: o.watcher,
    scope: { kind: "space", spaceId: o.eng.id },
    delivery: { mode: "next_prompt" },
  });
  await subscribe(s, {
    watcher: o.reviewer,
    scope: { kind: "session", sessionId: o.watcher },
    delivery: { mode: "next_prompt" },
  });
  const kept = await subscribe(s, {
    watcher: o.reviewer,
    scope: { kind: "space", spaceId: o.eng.id },
    delivery: { mode: "next_prompt" },
  });
  s.inbox.add({ origin: { by: "meatspace", at: "here" }, to: o.watcher, from: null, kind: "message", text: "waiting" });
  const ended = await s.call(`/agents/sessions/${o.watcher}`, { method: "DELETE" });
  expect(ended.status).toBe(204);
  expect((await list(s)).filter((x) => !x.builtIn).map((x) => x.id)).toEqual([kept.id]);
  expect((await list(s)).some((x) => x.id === mine.id)).toBe(false);
  expect(s.inbox.of(o.watcher).filter((e) => !e.deliveredAt)).toEqual([]);
});

test("a new conversation hands the old agent's follows and followers to the new one", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam();
  const next = { mode: "next_prompt" };
  await subscribe(s, { watcher: lead, scope: { kind: "session", sessionId: worker }, delivery: next });
  await subscribe(s, { watcher: worker, scope: { kind: "session", sessionId: lead }, delivery: next });
  const fresh = await s.spaceAgents.newConversation(top.id);
  const stored = (await list(s)).filter((x) => !x.builtIn);
  expect(stored.map((x) => [x.watcher, x.scope.kind === "session" && x.scope.sessionId])).toEqual([
    [fresh.id, worker],
    [worker, fresh.id],
  ]);
}, 30_000);

test("a briefing whose summary failed is covered by the next briefing's summary", async () => {
  let down = true;
  const prompts: string[] = [];
  const s = makeServer(undefined, undefined, async (prompt) => {
    prompts.push(prompt);
    if (down) throw new Error("claude was stopped (SIGKILL)");
    return "all told";
  });
  const o = await org(s);
  await subscribe(s, {
    watcher: o.watcher,
    scope: { kind: "role", roleId: "builder" },
    delivery: { mode: "next_prompt" },
  });
  await s.ask(o.b1, "first-stretch");
  const failed = await s.ask(o.watcher, "hi");
  expect(failed).toContain("couldn't write a summary");

  down = false;
  await s.ask(o.b2, "second-stretch");
  const reply = await s.ask(o.watcher, "and now?");
  expect(reply).toContain("all told");
  expect(reply).toContain("since your last briefing with a summary");
  const last = prompts.at(-1) as string;
  expect(last).toContain("first-stretch");
  expect(last).toContain("second-stretch");

  // Told once the summary worked: the next one starts from there.
  await s.ask(o.b1, "third-stretch");
  await s.ask(o.watcher, "again");
  expect(prompts.at(-1)).not.toContain("first-stretch");
}, 30_000);
