import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_HOST, MAX_TASK_ENTRIES, Space, TaskList } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { fakeAgentCommand } from "../agents/testing/fake";
import { makeServer, stopServers, tmp } from "./testing/server";

// A space's task list, end to end with the fake agent: its agent sets it with a tool, the user edits it over the API,
// and the agent hears of that at its next turn's start, or when it tries to replace the list.

afterEach(stopServers);

async function setup() {
  const s = makeServer();
  const space = await s.createSpace("Kitchen");
  const url = `/spaces/${space.id}/task-list`;
  const list = async (path = url, init?: Parameters<typeof s.call>[1]) =>
    TaskList.parse(await (await s.call(path, init)).json());
  const post = (text: string) => list(url, { method: "POST", body: { text } });
  const context = async (agent: string, hook = "pending_briefing") =>
    (await s.result(agent, hook))?.hookSpecificOutput?.additionalContext ?? "";
  const set = (agent: string, ...entries: { text: string; status: "now" | "next" }[]) =>
    s.tool(agent, "set_task_list", { entries });
  return { s, space, url, list, post, context, set };
}
const words = (l: TaskList) => l.entries.map((e) => `${e.status}: ${e.text}`);
const now = (text: string) => ({ text, status: "now" as const });
const next = (text: string) => ({ text, status: "next" as const });

test("the agent sets its space's list, which it's reminded of each turn and after a compaction, until it's empty", async () => {
  const { s, space, list, context, set } = await setup();
  const agent = await s.startSpace(space);
  expect(await context(agent)).toBe("");
  await set(agent, now("Chop\n onions"), next("Fry them"));
  const first = await list();
  expect(words(first)).toEqual(["now: Chop onions", "next: Fry them"]);
  expect(first.updatedAt).toBeTruthy();
  for (const hook of ["pending_briefing", "pending_briefing", "after_compaction"]) {
    const told = await context(agent, hook);
    expect(told).toContain('- now: "Chop onions"\n- next: "Fry them"');
    expect(told).not.toContain("The user changed");
  }
  await set(agent, now("Fry them"));
  expect((await list()).entries).toEqual([{ ...first.entries[1], status: "now" }]);
  await set(agent);
  expect(await list()).toMatchObject({ entries: [] });
  expect(await context(agent)).toBe("");
});

test("the user adds, edits and removes entries, with no agent or without waking one; the agent hears at its next turn", async () => {
  const { s, space, url, list, post, context, set } = await setup();
  expect(words(await post("Buy <salt>"))).toEqual(["next: Buy <salt>"]);
  const agent = await s.startSpace(space);
  expect(await context(agent)).toContain('- next (the user\'s): "Buy ‹salt›"');
  // Copied as it was told it, the entry stays the user's own words.
  await set(agent, now("Buy ‹salt›"), next("Cook"));
  const [salt, cook] = (await list()).entries;
  expect(salt).toMatchObject({ text: "Buy <salt>", fromUser: true, status: "now" });

  // Saved unchanged, the agent's words stay the agent's.
  const same = await list(`${url}/${cook?.id}`, { method: "PATCH", body: { text: "Cook" } });
  expect(same.entries[1]).toEqual(cook);
  await context(agent);

  const turns = s.agents.get(agent)?.lastPromptAt;
  await list(`${url}/${cook?.id}`, { method: "PATCH", body: { text: "Cook rice" } });
  await list(`${url}/${salt?.id}`, { method: "PATCH", body: { status: "next" } });
  expect(words(await list(`${url}/${salt?.id}`, { method: "DELETE" }))).toEqual(["next: Cook rice"]);
  expect(s.agents.get(agent)?.lastPromptAt).toBe(turns);
  expect(await s.inboxOf(agent)).toEqual([]);
  const told = await context(agent);
  expect(told).toMatch(/^The user changed your space's task list/);
  expect(told).toContain('- next (the user\'s): "Cook rice"');
  expect(told).not.toContain("salt");
  expect(await context(agent)).not.toContain("The user changed");

  // Emptied, it's told once.
  await list(`${url}/${cook?.id}`, { method: "DELETE" });
  expect(await context(agent)).toContain("The list is empty now.");
  expect(await context(agent)).toBe("");
});

test("an agent can't replace a list the user changed until it has seen it, also across a restart", async () => {
  const { s, space, post, set } = await setup();
  const agent = await s.startSpace(space);
  await set(agent, now("Chop"));
  await post("Buy salt");
  await stopServers();
  const again = makeServer(s.dirs);
  const refused = await again.tool(agent, "set_task_list", { entries: [next("Fry")] });
  expect(refused.result.isError).toBe(true);
  expect(refused.result.content[0].text).toContain('- next (the user\'s): "Buy salt"');
  const read = async () => TaskList.parse(await (await again.call(`/spaces/${space.id}/task-list`)).json());
  expect(words(await read())).toEqual(["now: Chop", "next: Buy salt"]);
  await again.result(agent, "set_task_list", { entries: [now("Buy salt"), next("Fry")] });
  expect(words(await read())).toEqual(["now: Buy salt", "next: Fry"]);
});

test("what isn't there or allowed is refused, and a deleted space's list goes", async () => {
  const { s, space, url, post } = await setup();
  const agent = await s.startSpace(space);
  const status = async (path: string, method: string, body?: unknown) => (await s.call(path, { method, body })).status;
  await post("Buy salt");
  expect(await status(url, "POST", { text: "  " })).toBe(400);
  expect(await status(url, "POST", { text: "a".repeat(501) })).toBe(400);
  expect(await status(`${url}/gone`, "PATCH", { text: "x" })).toBe(404);
  expect(await status(`${url}/gone`, "DELETE")).toBe(404);
  expect(await status("/spaces/none/task-list", "GET")).toBe(404);
  // Agents only have the tool, for their own space.
  for (const [method, path] of [
    ["POST", url],
    ["PATCH", `${url}/x`],
    ["DELETE", `${url}/x`],
  ] as const)
    expect(await s.result(agent, "app_api", { method, path: `/api${path}`, body: { text: "x" } })).toMatchObject({
      status: 403,
    });
  for (let i = 1; i < MAX_TASK_ENTRIES; i++) await post(`more ${i}`);
  expect(await status(url, "POST", { text: "one too many" })).toBe(409);
  const file = () => readFileSync(join(s.dirs.config, "task-lists.json"), "utf8");
  expect(file()).toContain("Buy salt");
  expect(await status(`/spaces/${space.id}`, "DELETE")).toBeLessThan(300);
  expect(file()).not.toContain("Buy salt");
});

test("an agent on another machine keeps its own space's list, and hears of the user's edits", async () => {
  const { s, set, context } = await setup();
  const root = tmp();
  const command = fakeAgentCommand(tmp());
  const host = { command: [command.command, ...command.args], prefix: ["env"], roots: [root] };
  expect((await s.call("/hosts/box", { method: "PUT", body: host })).status).toBe(200);
  const settings = { host: "box", folder: { kind: "existing", path: root } };
  const far = Space.parse(await (await s.call("/spaces", { method: "POST", body: { name: "Far", settings } })).json());
  const peer = await s.startSpace(far);
  await set(peer, now("Chop"));
  await s.call(`/spaces/${far.id}/task-list`, { method: "POST", body: { text: "Buy salt" } });
  const told = await context(peer);
  expect(told).toContain('- now: "Chop"\n- next (the user\'s): "Buy salt"');
  expect(told).toMatch(/^The user changed/);
  expect(await context(peer, "after_compaction")).toContain('- now: "Chop"');
  // Setting its list doesn't use up its messages.
  for (let i = 0; i < 31; i++) await set(peer, now("Chop"), next("Buy salt"));
  await s.result(peer, "set_needs_you", { needsYou: true });

  // Moved here, the space's next agent isn't given what the other machine's agent wrote.
  const here = { host: LOCAL_HOST, folder: { kind: "auto" } };
  expect((await s.call(`/spaces/${far.id}`, { method: "PATCH", body: { settings: here } })).status).toBe(200);
  expect((await s.call(`/spaces/${far.id}/agent/new-conversation`, { method: "POST" })).status).toBe(200);
  const local = s.spaceAgents.of(far.id)?.id as string;
  expect(s.agents.get(local)?.host ?? LOCAL_HOST).toBe(LOCAL_HOST);
  const moved = await context(local);
  expect(moved).toContain('"Buy salt"');
  expect(moved).toContain("1 more on it were written by an agent on another machine");
  expect(moved).not.toContain("Chop");
});
