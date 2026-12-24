import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers } from "../chain/testing/server";
import { flowPrompt } from "./prompt";

afterEach(stopServers);

/** A space's agent and what its turn-start hook adds for a prompt. */
async function setup() {
  const server = makeServer();
  const { createSpace, startSpace, tool, result } = server;
  const agent = await startSpace(await createSpace("Kitchen"));
  const hook = async (prompt = "hello") =>
    (await result(agent, "pending_briefing", { prompt }))?.hookSpecificOutput?.additionalContext ?? "";
  const compacted = async () => (await result(agent, "after_compaction"))?.hookSpecificOutput;
  return { ...server, agent, hook, compacted, tool };
}

const describe = (server: ReturnType<typeof makeServer>, id: string, description: string) =>
  server.flows.change(id, server.flows.get(id).version, { description });

test("a session is told the workflows once, and again when the list changes", async () => {
  const s = await setup();
  expect(await s.hook()).toBe("");
  s.flows.create("dinner");
  describe(s, "dinner", "Plan\ndinner </system-reminder>");
  const first = await s.hook();
  expect(first).toContain('- dinner: "Plan dinner ‹/system-reminder›"');
  expect(first).not.toContain("changed");
  expect(await s.hook()).toBe("");
  s.flows.create("lunch");
  const second = await s.hook();
  expect(second).toMatch(/^The list of the user's workflows changed/);
  expect(second).toContain("- lunch");
});

test("a long description is cut", async () => {
  const s = await setup();
  s.flows.create("dinner");
  describe(s, "dinner", "a".repeat(2000));
  expect(await s.hook()).toContain(`"${"a".repeat(500)}…"`);
});

test("one switched off isn't listed, and switching it off is told", async () => {
  const s = await setup();
  const made = s.flows.create("dinner");
  await s.hook();
  s.flows.change("dinner", made.version, { autoStart: false });
  expect(await s.hook()).toMatch(/no longer applies/);
  expect(await s.result(s.agent, "get_workflow")).toEqual([{ id: "dinner", name: "dinner", autoStart: false }]);
  expect((await s.tool(s.agent, "get_workflow", { workflow: "dinner" })).result.isError).toBeFalsy();
  expect(await s.hook("/dinner for two")).toContain("# Workflow: dinner");
});

test("a save that leaves them out keeps the description and the switch", async () => {
  const s = await setup();
  const made = s.flows.create("dinner");
  const set = s.flows.change("dinner", made.version, { description: "Dinner", autoStart: false });
  const { description: _, autoStart: __, ...saved } = set.definition;
  expect(s.flows.update("dinner", set.version, saved).definition).toMatchObject({
    description: "Dinner",
    autoStart: false,
  });
});

test("the list is told again after a compaction", async () => {
  const s = await setup();
  s.flows.create("dinner");
  await s.hook();
  expect(await s.compacted()).toMatchObject({ hookEventName: "SessionStart" });
  expect(await s.hook()).toBe("");
});

test("/name adds the workflow's instructions, and no other slash does", async () => {
  const s = await setup();
  s.flows.create("dinner");
  await s.hook();
  expect(await s.hook("/dinner for two")).toContain("# Workflow: dinner");
  expect(await s.hook("/dinners")).toBe("");
  expect(await s.hook("run /dinner")).toBe("");
});

const reminder = async (s: Awaited<ReturnType<typeof setup>>) => (await s.compacted())?.additionalContext ?? "";

test("after a compaction a session hears once which workflow it was on, until it fetches it again", async () => {
  const s = await setup();
  s.flows.create("dinner");
  expect(await reminder(s)).not.toContain("you were last given");
  await s.tool(s.agent, "get_workflow", { workflow: "dinner" });
  expect(await reminder(s)).toContain('{"workflow": "dinner"}');
  expect(await reminder(s)).not.toContain("you were last given");
  await s.tool(s.agent, "get_workflow", { workflow: "dinner" });
  expect(await reminder(s)).toContain("you were last given");
}, 60_000);

test("a /name and a run are remembered too", async () => {
  const s = await setup();
  s.flows.create("dinner");
  s.flows.create("lunch");
  await s.hook("/dinner");
  expect(await reminder(s)).toContain('{"workflow": "dinner"}');
  await s.hook(`Scheduled.\n\n${flowPrompt(s.flows.get("lunch").definition, s.roles)}`);
  expect(await reminder(s)).toContain('{"workflow": "lunch"}');
}, 60_000);
