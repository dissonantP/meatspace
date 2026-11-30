import { statSync } from "node:fs";
import { join } from "node:path";
import { SpaceWithState } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, summarized, until } from "./testing/server";

// QA for task 168: descriptions are written in the background as spaces go idle, through the
// HTTP API only (no Summary tab is ever read), with the fake ACP agent and a fake summarizer whose
// every answer is new, so nothing is hidden by a summary coming out the same.

afterEach(stopServers);

type Server = ReturnType<typeof makeServer>;
let runs = 0;
const fresh = async (prompt: string) => {
  summarized.push(prompt);
  return `qa ${++runs} of ${prompt.split("\n").at(-1)}`;
};
const auto = async (s: Server, id: string) =>
  SpaceWithState.parse(await (await s.call(`/spaces/${id}`)).json()).autoDescription;
/** Description calls for the space at `path` (e.g. "Org / Leaf"). */
const describing = (path: string) =>
  summarized.filter((p) => p.startsWith("You keep the description") && p.includes(`\nSpace: ${path}\n`));
const briefs = () => summarized.filter((p) => p.startsWith("You brief"));
const settle = () => new Promise((r) => setTimeout(r, 300));
const mtime = (s: Server, file: string) => statSync(join(s.dirs.config, file)).mtimeMs;

test("a leaf's idle describes it and every idle space above it, agentless ones included, unread", async () => {
  const s = makeServer(undefined, undefined, fresh);
  const org = await s.createSpace("QOrg");
  const group = await s.createSpace("QGroup", org.id);
  const leaf = await s.createSpace("QLeaf", group.id);
  const quiet = await s.createSpace("QQuiet", org.id);
  const briefsBefore = briefs().length;
  const agent = await s.startSpace(leaf);
  await s.ask(agent, "build the thing");

  for (const [id, what] of [
    [leaf.id, "leaf"],
    [group.id, "group"],
    [org.id, "org"],
  ] as const)
    await until(() => auto(s, id), `${what}'s description`);
  expect(await auto(s, quiet.id)).toBeUndefined();
  expect(describing("QOrg / QQuiet")).toEqual([]);
  expect(briefs().length).toBe(briefsBefore);

  // The registry tool shows them to agents.
  const tree = await s.result(agent, "list_spaces");
  const orgNode = tree.children.find((c: { spaceId: string }) => c.spaceId === org.id);
  expect(orgNode.description).toMatch(/^qa \d+ of /);
  expect(orgNode.children.find((c: { spaceId: string }) => c.spaceId === group.id).description).toMatch(/^qa /);

  // Another turn rolls each description forward from the one so far.
  await settle();
  const leafBefore = await auto(s, leaf.id);
  const calls = describing("QOrg / QGroup / QLeaf").length;
  await s.ask(agent, "more work");
  await until(() => describing("QOrg / QGroup / QLeaf").length > calls, "the leaf's refresh");
  await until(async () => (await auto(s, leaf.id)) !== leafBefore, "a new leaf description");
  expect(describing("QOrg / QGroup / QLeaf").at(-1)).toContain(`Description so far:\n${leafBefore}`);

  // Kept over a restart.
  await settle();
  const kept = await auto(s, org.id);
  await stopServers();
  expect(await auto(makeServer(s.dirs, undefined, fresh), org.id)).toBe(kept);
}, 40_000);

test("a space with a turn running anywhere under it waits until all of it is idle", async () => {
  const s = makeServer(undefined, undefined, fresh);
  const org = await s.createSpace("WOrg");
  const mid = await s.createSpace("WMid", org.id);
  const deep = await s.createSpace("WDeep", mid.id);
  const near = await s.createSpace("WNear", org.id);
  const deepAgent = await s.startSpace(deep);
  const nearAgent = await s.startSpace(near);
  await until(() => auto(s, org.id), "Org's first description");
  await settle();
  const before = { org: describing("WOrg").length, mid: describing("WOrg / WMid").length };

  expect((await s.prompt(deepAgent, "wait")).status).toBe(202);
  await until(() => s.state(deepAgent) === "running", "the deep turn");
  const nearCalls = describing("WOrg / WNear").length;
  await s.ask(nearAgent, "work while deep runs");
  await until(() => describing("WOrg / WNear").length > nearCalls, "near's own refresh");
  await settle();
  expect(describing("WOrg").length).toBe(before.org);
  expect(describing("WOrg / WMid").length).toBe(before.mid);

  await s.call(`/agents/sessions/${deepAgent}/cancel`, { method: "POST" });
  await until(() => describing("WOrg").length > before.org, "Org's refresh once all is idle");
  await until(() => describing("WOrg / WMid").length > before.mid, "Mid's refresh");
}, 40_000);

test("an override in settings wins and the automatic one isn't refreshed under it", async () => {
  const s = makeServer(undefined, undefined, fresh);
  const org = await s.createSpace("OOrg");
  const leaf = await s.createSpace("OLeaf", org.id);
  const agent = await s.startSpace(leaf);
  const autoBefore = await until(() => auto(s, org.id), "Org's description");
  await settle();
  expect(
    (await s.call(`/spaces/${org.id}`, { method: "PATCH", body: { settings: { description: "Mine." } } })).status,
  ).toBe(200);
  const calls = describing("OOrg").length;
  const leafCalls = describing("OOrg / OLeaf").length;
  await s.ask(agent, "keep going");
  await until(() => describing("OOrg / OLeaf").length > leafCalls, "the leaf still refreshes");
  await settle();
  expect(describing("OOrg").length).toBe(calls);
  expect(await auto(s, org.id)).toBe(autoBefore);
  const tree = await s.result(agent, "list_spaces");
  expect(tree.children.find((c: { spaceId: string }) => c.spaceId === org.id).description).toBe("Mine.");
  // Also over a restart.
  await settle();
  await stopServers();
  const again = makeServer(s.dirs, undefined, fresh);
  const sp = SpaceWithState.parse(await (await again.call(`/spaces/${org.id}`)).json());
  expect(sp.settings.description).toBe("Mine.");
}, 40_000);

test("nothing is summarized or written without new activity", async () => {
  const s = makeServer(undefined, undefined, fresh);
  const org = await s.createSpace("NOrg");
  const leaf = await s.createSpace("NLeaf", org.id);
  const other = await s.createSpace("NOther");
  const agent = await s.startSpace(leaf);
  const otherAgent = await s.startSpace(other);
  await until(() => auto(s, org.id), "Org's description");
  await settle();

  // Idle, nothing happens.
  const n = summarized.length;
  const files = { d: mtime(s, "space-descriptions.json"), b: mtime(s, "summaries.json") };
  await settle();
  expect(summarized.length).toBe(n);

  // Activity elsewhere doesn't touch this branch: no session roll, no combine, no description.
  // Its own units only: NLeaf's session roll, NOrg's combine and either description (Home's combine
  // quotes NOrg's summary, as it should).
  const mine = () =>
    summarized.filter((p) => p.includes("in space NOrg") || /\nSpace: NOrg( \/ NLeaf)?\n/.test(p)).length;
  const m = mine();
  expect(m).toBeGreaterThan(0);
  await s.ask(otherAgent, "unrelated");
  await until(() => describing("NOther").length > 0, "the other space's refresh");
  await settle();
  expect(mine()).toBe(m);
  void agent;

  // A restart with no new activity summarizes and writes nothing.
  const after = summarized.length;
  const filesNow = { d: mtime(s, "space-descriptions.json"), b: mtime(s, "summaries.json") };
  await stopServers();
  const again = makeServer(s.dirs, undefined, fresh);
  await again.idle(agent);
  await new Promise((r) => setTimeout(r, 1000));
  expect(summarized.length).toBe(after);
  expect(mtime(again, "space-descriptions.json")).toBe(filesNow.d);
  expect(mtime(again, "summaries.json")).toBe(filesNow.b);
  expect(files.d).toBeLessThanOrEqual(filesNow.d);
}, 40_000);
