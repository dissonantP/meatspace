import { SpaceSummary, SpaceWithState } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, summarized, until } from "./testing/server";

// Spaces' descriptions, end to end with the fake ACP agent and the fake summarizer (which answers
// with the prompt's last line): written automatically from branch summaries as spaces go idle, overridden from the
// space's settings or by its agent, and listed for every agent with the space tree.

afterEach(stopServers);

type Server = ReturnType<typeof makeServer>;
const summary = async (s: Server, id: string) =>
  SpaceSummary.parse(await (await s.call(`/spaces/${id}/summary`)).json());
const space = async (s: Server, id: string) => SpaceWithState.parse(await (await s.call(`/spaces/${id}`)).json());
const describing = (name: string) =>
  summarized.filter((p) => p.startsWith("You keep the description") && p.includes(`\nSpace: ${name}\n`));
const autoOf = async (s: Server, id: string) => (await space(s, id)).autoDescription;
/** The space's description once it's the one written from its branch summary as it is now. */
const settled = (s: Server, id: string) =>
  until(async () => {
    const auto = await autoOf(s, id);
    return auto?.endsWith(` of ${await s.summaries.space(id)}`) && auto;
  }, "the description from the branch summary");
/** Like the fake summarizer, but every summary is new, as a real one's would be after new activity. */
let runs = 0;
const fresh = async (prompt: string) => {
  summarized.push(prompt);
  return `summary ${++runs} of ${prompt.split("\n").at(-1)}`;
};

test("a space that goes idle gets its description from its branch summary and the one so far, unread", async () => {
  const s = makeServer(undefined, undefined, fresh);
  const { top, task, worker } = await s.spaceTeam();
  const quiet = await s.createSpace("Quiet");
  expect((await summary(s, quiet.id)).description).toBeUndefined();
  expect(describing("Quiet")).toEqual([]);

  const before = await settled(s, task.id);
  expect(describing("Team / Task")[0]).not.toContain("Description so far");
  const calls = { task: describing("Team / Task").length, team: describing("Team").length };
  await s.ask(worker, "fix the tests");
  await until(() => describing("Team / Task").length > calls.task, "the description refreshed");
  const description = await settled(s, task.id);
  expect(description).not.toBe(before);
  expect(describing("Team / Task").at(-1)).toContain(`Description so far:\n${before}`);
  // Team's agent is idle too, so Team's description is refreshed with it.
  await until(() => describing("Team").length > calls.team, "the parent's description refreshed");
  expect(await settled(s, top.id)).toMatch(/^summary \d+ of /);
  // All of it without anyone reading a Summary tab.
  expect(summarized.filter((p) => p.startsWith("You brief the person"))).toEqual([]);

  // Kept over a restart.
  await stopServers();
  expect(await autoOf(makeServer(s.dirs, undefined, fresh), task.id)).toBe(description);
}, 30_000);

test("a space with a turn running under it isn't idle", async () => {
  const s = makeServer(undefined, undefined, fresh);
  const { top, lead, worker } = await s.spaceTeam();
  await settled(s, top.id);
  const calls = describing("Team").length;
  expect((await s.prompt(worker, "wait")).status).toBe(202);
  await until(() => s.state(worker) === "running", "the worker's turn");
  await s.ask(lead, "plan");
  // Give a background refresh the time it would take.
  await new Promise((r) => setTimeout(r, 100));
  expect(describing("Team").length).toBe(calls);
  await s.call(`/agents/sessions/${worker}/cancel`, { method: "POST" });
  await until(() => describing("Team").length > calls, "Team's description once all is idle");
}, 30_000);

test("a description set in settings overrides the automatic one until cleared, and isn't refreshed meanwhile", async () => {
  const s = makeServer();
  const { top, lead, worker } = await s.spaceTeam();
  const auto = await settled(s, top.id);
  const patch = (description: string | null) =>
    s.call(`/spaces/${top.id}`, { method: "PATCH", body: { settings: { description } } });

  expect((await patch("The team that ships Meatspace.")).status).toBe(200);
  const calls = describing("Team").length;
  await s.ask(worker, "more work");
  await s.ask(lead, "plan");
  expect((await summary(s, top.id)).description).toBe("The team that ships Meatspace.");
  // Give a background refresh the time it would take.
  await new Promise((r) => setTimeout(r, 100));
  expect(describing("Team").length).toBe(calls);
  expect(await autoOf(s, top.id)).toBe(auto);

  expect((await patch(null)).status).toBe(200);
  expect((await space(s, top.id)).settings.description).toBeUndefined();
  expect((await summary(s, top.id)).description).toBe(auto);
  expect((await patch("  ")).status).toBe(400);
}, 30_000);

test("any agent lists the space tree with descriptions and handles, describes its own space, and messages by handle", async () => {
  const s = makeServer();
  const { top, task, lead, worker } = await s.spaceTeam();
  await s.ask(worker, "work");
  const auto = await settled(s, task.id);

  const set = await s.result(lead, "set_description", { text: " Leads the team. " });
  expect(set).toEqual({ spaceId: top.id, description: "Leads the team." });
  expect((await space(s, top.id)).settings.description).toBe("Leads the team.");

  const tree = await s.result(worker, "list_spaces");
  expect(tree).toMatchObject({ name: "local", state: "idle" });
  const team = tree.children.find((c: { spaceId: string }) => c.spaceId === top.id);
  expect(team).toEqual({
    spaceId: top.id,
    name: "Team",
    description: "Leads the team.",
    state: "idle",
    // The worker is calling the tool, mid-turn.
    children: [{ spaceId: task.id, name: "Task", description: auto, state: "working", children: [] }],
  });
  // The worker's turns since may have refreshed it.
  expect((await s.result(lead, "inspect_space")).children[0].description).toMatch(/^summary of /);

  // The handle is what message_agent takes.
  const { entryId } = await s.result(worker, "message_agent", { spaceId: team.spaceId, text: "hi lead" });
  await until(async () => (await s.inboxOf(lead)).find((e) => e.id === entryId), "the message");

  // Empty text clears it, so the automatic one counts again.
  expect(await s.result(lead, "set_description", { text: "" })).toEqual({
    spaceId: top.id,
    description: expect.stringMatching(/^summary of /),
  });
  expect((await space(s, top.id)).settings.description).toBeUndefined();
}, 30_000);

test("set_description with a spaceId writes that space if it's the caller's or below, and refuses otherwise", async () => {
  const s = makeServer();
  const { top, task, lead, worker } = await s.spaceTeam();

  expect(await s.result(lead, "set_description", { text: "Child.", spaceId: task.id })).toMatchObject({
    spaceId: task.id,
    description: "Child.",
  });
  expect((await space(s, task.id)).settings.description).toBe("Child.");
  expect((await space(s, top.id)).settings.description).toBeUndefined();

  const { result } = await s.tool(worker, "set_description", { text: "x", spaceId: top.id });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("isn't yours or below yours");
  expect((await space(s, top.id)).settings.description).toBeUndefined();
}, 30_000);
