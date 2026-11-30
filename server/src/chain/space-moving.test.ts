import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, summarized } from "./testing/server";

// When a space is moved, the old parent is briefed up to the move and the new parent starts there.

afterEach(stopServers);

const briefed = (reply: string) => reply.startsWith("echo: [Meatspace briefing ");
const move = (s: ReturnType<typeof makeServer>, id: string, parentId: string) =>
  s.call(`/spaces/${id}/move`, { method: "POST", body: { parentId } });
const prompts = () => summarized.filter((p) => p.startsWith("You brief")).join("\n");

test("the old parent hears what happened up to the move and that it moved; the new parent starts at the move", async () => {
  const s = makeServer();
  const { task, lead, worker } = await s.spaceTeam();
  const other = await s.createSpace("Other");
  const otherLead = await s.startSpace(other);
  await s.ask(worker, "before the move");
  expect((await move(s, task.id, other.id)).status).toBeLessThan(300);
  await s.ask(worker, "after the move");
  const old = await s.ask(lead, "news?");
  expect(old).toContain("Team / Task: space moved to Other");
  expect(prompts()).toContain("prompted: before the move");
  expect(prompts()).not.toContain("prompted: after the move");
  const fresh = await s.ask(otherLead, "news?");
  expect(fresh).toContain("Other / Task: space moved here from Team");
  expect(prompts()).toContain("prompted: after the move");
  expect(briefed(await s.ask(lead, "again?"))).toBe(false);
  expect(briefed(await s.ask(otherLead, "again?"))).toBe(false);
}, 30_000);

test("the new parent isn't told what happened before the move", async () => {
  const s = makeServer();
  const { task, worker } = await s.spaceTeam();
  const other = await s.createSpace("Other");
  const otherLead = await s.startSpace(other);
  await s.ask(worker, "old news xyz");
  await move(s, task.id, other.id);
  await s.ask(otherLead, "news?");
  expect(prompts()).not.toContain("old news xyz");
}, 30_000);

test("a moved subtree's deeper spaces are handed off too", async () => {
  const s = makeServer();
  const { task, lead } = await s.spaceTeam();
  const deep = await s.startSpace(await s.createSpace("Deep", task.id));
  const other = await s.createSpace("Other");
  const otherLead = await s.startSpace(other);
  await s.ask(deep, "deep before");
  await move(s, task.id, other.id);
  await s.ask(deep, "deep after");
  expect(await s.ask(lead, "news?")).toContain("space moved to Other");
  expect(prompts()).toContain("prompted: deep before");
  expect(prompts()).not.toContain("prompted: deep after");
  await s.ask(otherLead, "news?");
  expect(prompts()).toContain("prompted: deep after");
  expect(prompts().match(/prompted: deep before/g)).toHaveLength(1);
}, 30_000);

test("moving back hands off again: each parent hears its own stretch once", async () => {
  const s = makeServer();
  const { task, top, lead, worker } = await s.spaceTeam();
  const other = await s.createSpace("Other");
  const otherLead = await s.startSpace(other);
  await s.ask(worker, "first stretch");
  await move(s, task.id, other.id);
  await s.ask(worker, "second stretch");
  await move(s, task.id, top.id);
  await s.ask(worker, "third stretch");
  await s.ask(lead, "news?");
  await s.ask(otherLead, "news?");
  const all = prompts();
  for (const stretch of ["first", "second", "third"])
    expect(all.match(new RegExp(`prompted: ${stretch} stretch`, "g"))).toHaveLength(1);
  expect(briefed(await s.ask(lead, "again?"))).toBe(false);
  expect(briefed(await s.ask(otherLead, "again?"))).toBe(false);
}, 30_000);
