import { HOME_SPACE_ID } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, summarized, until } from "./testing/server";

// A parent hears what happened in a space (or session) that closed, and that it closed.

afterEach(stopServers);

const briefed = (reply: string) => reply.startsWith("echo: [Meatspace briefing ");
const lastBriefingPrompt = () => summarized.findLast((p) => p.startsWith("You brief")) ?? "";
const del = (s: ReturnType<typeof makeServer>, id: string) => s.call(`/spaces/${id}`, { method: "DELETE" });

test("a deleted subspace's last exchanges and the fact it closed reach the parent, once", async () => {
  const s = makeServer();
  const { task, lead, worker } = await s.spaceTeam();
  await s.ask(worker, "final task");
  expect((await del(s, task.id)).status).toBe(204);
  const reply = await s.ask(lead, "what's new?");
  expect(briefed(reply)).toBe(true);
  expect(reply).toContain("- Team / Task: space closed by the user.");
  expect(lastBriefingPrompt()).toContain("prompted: final task");
  expect(briefed(await s.ask(lead, "again?"))).toBe(false);
}, 30_000);

test("a space with no activity still tells the parent it closed", async () => {
  const s = makeServer();
  const { task, lead } = await s.spaceTeam();
  await del(s, task.id);
  expect(await s.ask(lead, "hm?")).toContain("- Team / Task: space closed by the user.");
}, 30_000);

test("a grandchild closing is told through the roll-up, and once", async () => {
  const s = makeServer();
  const { task, lead } = await s.spaceTeam();
  const deepSpace = await s.createSpace("Deep", task.id);
  const deep = await s.startSpace(deepSpace);
  await s.ask(deep, "deep final");
  expect((await del(s, deepSpace.id)).status).toBe(204);
  const reply = await s.ask(lead, "news?");
  expect(reply).toContain("Team / Task / Deep: space closed by the user");
  expect(reply.match(/^- .*space closed by/gm)).toHaveLength(1);
  expect(summarized.some((p) => p.includes("prompted: deep final"))).toBe(true);
  expect(briefed(await s.ask(lead, "again?"))).toBe(false);
}, 30_000);

test("deleting a subtree tells the parent about every space in it, once", async () => {
  const s = makeServer();
  const { task, lead } = await s.spaceTeam();
  const deep = await s.startSpace(await s.createSpace("Deep", task.id));
  await s.ask(deep, "deep final");
  await del(s, task.id);
  const reply = await s.ask(lead, "news?");
  expect(reply).toContain("Team / Task: space closed by the user (with 1 space under it)");
  expect(briefed(await s.ask(lead, "again?"))).toBe(false);
}, 30_000);

test("a new conversation in a subspace tells the parent the old session closed, but not in its own space", async () => {
  const s = makeServer();
  const { task, top, lead, worker } = await s.spaceTeam();
  await s.ask(worker, "old work");
  expect((await s.call(`/spaces/${task.id}/agent/new-conversation`, { method: "POST" })).status).toBeLessThan(300);
  const reply = await s.ask(lead, "news?");
  expect(reply).toContain("closed (replaced by a new conversation)");
  // The lead's own new conversation isn't news to itself.
  await s.ask(lead, "my own work");
  await s.call(`/spaces/${top.id}/agent/new-conversation`, { method: "POST" });
  const fresh = (await until(() => s.spaceAgents.of(top.id)?.id !== lead || undefined, "the new agent")) as unknown;
  void fresh;
  const next = s.spaceAgents.of(top.id)?.id as string;
  await until(() => s.agents.get(next)?.state === "idle" || undefined, "idle");
  expect(await s.ask(next, "hi")).not.toContain("my own work");
}, 30_000);

test("a manager closing its own space after it reported is one count line; the closer is named by its space", async () => {
  const s = makeServer();
  const { task, top, lead, worker } = await s.spaceTeam();
  const two = await s.createSpace("Task two", top.id);
  const worker2 = await s.startSpace(two);
  await s.result(worker, "report", { text: "done" });
  await s.result(worker2, "report", { text: "done too" });
  s.spaces.delete(task.id, lead);
  s.spaces.delete(two.id, lead);
  const reply = await s.ask(lead, "news?");
  expect(reply).toContain("- closed 2 worker spaces.");
  expect(reply).not.toContain("space closed by");
}, 30_000);

test("a close by the user, by another agent, or without a report keeps its own line", async () => {
  const s = makeServer();
  const { task, top, lead, worker } = await s.spaceTeam();
  const other = await s.createSpace("Other", top.id);
  const otherWorker = await s.startSpace(other);
  const third = await s.createSpace("Third", top.id);
  await s.startSpace(third);
  await s.result(worker, "report", { text: "done" });
  await s.result(otherWorker, "report", { text: "done" });
  s.spaces.delete(task.id, otherWorker); // closed by another agent
  s.spaces.delete(other.id, lead); // routine
  s.spaces.delete(third.id, lead); // no report
  const reply = await s.ask(lead, "news?");
  expect(reply).toContain("Team / Task: space closed by agent Other");
  expect(reply).toContain("Team / Third: space closed by agent Team");
  expect(reply).toContain("- closed 1 worker space.");
}, 30_000);

test("what an agent did up to a moment is still found when its space closed after it", async () => {
  const s = makeServer();
  const { task, worker } = await s.spaceTeam();
  const start = { pos: 0, at: new Date(0).toISOString() };
  await s.ask(worker, "last work");
  const until = s.briefings.snapshot();
  expect((await del(s, task.id)).status).toBe(204);
  const found = s.briefings.changes("user", { kind: "space", spaceId: HOME_SPACE_ID }, start, until);
  expect(found?.changes.map((c) => c.session.id)).toContain(worker);
}, 30_000);

test("Daily goals' read takes in the spaces at the root, closed ones too; Home's summary doesn't", async () => {
  const s = makeServer();
  const aside = await s.createSpace("Aside");
  s.spaces.move(aside.id, { parentId: null });
  const worker = await s.startSpace(aside);
  const start = { pos: 0, at: new Date(0).toISOString() };
  await s.ask(worker, "root work");
  const scope = { kind: "space" as const, spaceId: HOME_SPACE_ID };
  const seen = (everywhere: boolean) => s.briefings.changes("user", scope, start, undefined, everywhere);
  expect(seen(true)?.changes.map((c) => c.session.id)).toContain(worker);
  expect(seen(false)).toBeUndefined();
  expect((await del(s, aside.id)).status).toBe(204);
  expect(seen(true)?.closed?.length ?? 0).toBeGreaterThan(0);
  expect(seen(false)).toBeUndefined();
}, 30_000);
