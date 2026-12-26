import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { rebuild } from "../rebuild";
import { lostTasks } from "../resume";
import { fakeAgentCommand, makeTestAgents } from "../testing/fake";
import { claudeCli } from "./claude";
import { CONTEXT_MARK } from "./cli";
import { codexTurnChange } from "./codex";

const stops: (() => unknown)[] = [];
afterEach(() => Promise.all(stops.splice(0).map((stop) => stop())));

/** A session of a CLI without hooks; the fake agent echoes what reached it. */
async function setup() {
  const test = makeTestAgents(
    (dir) => ({
      cli: { ...claudeCli, id: "codex", needsContext: true, turnChange: codexTurnChange },
      command: fakeAgentCommand(dir),
    }),
    { context: { prompt: () => "WORKFLOWS\n", compacted: () => "REMINDER" } },
  );
  const { agents, activity, dir } = test;
  stops.push(() => agents.close());
  const { id } = await agents.create(dir, { cli: "codex" });
  const said = (role: "agent" | "user") =>
    activity
      .events(id)
      .flatMap((e) =>
        (role === "user" ? e.type === "prompt" : e.type === "message" && e.role === "agent") && "text" in e
          ? [e.text]
          : [],
      );
  const send = async (text: string) => {
    await agents.prompt(id, text);
    await expect.poll(() => agents.get(id)?.state).toBe("idle");
  };
  return { ...test, id, said, send };
}

test("context goes with a prompt without showing in the chat, but not with one of the agent's commands", async () => {
  const { said, send } = await setup();
  await send("hello");
  expect(said("agent").at(-1)).toContain(`${CONTEXT_MARK}WORKFLOWS\nhello`);
  expect(said("user")).toEqual(["hello"]);
  await send("/review");
  expect(said("agent").at(-1)).not.toContain("WORKFLOWS");
});

test("the reminder after a compaction that no turn takes goes with the next prompt", async () => {
  const { said, send } = await setup();
  await send("compacts");
  await send("next");
  expect(said("agent").at(-1)).toContain("REMINDER");
});

test("a turn run again after a login keeps its context", async () => {
  const { agents, id, said, dir } = await setup();
  writeFileSync(join(dir, "logged-out"), "");
  await agents.prompt(id, "hello");
  await expect.poll(() => agents.hostsWaitingForLogin().size).toBe(1);
  rmSync(join(dir, "logged-out"));
  agents.loginRestored("local", "codex");
  await expect.poll(() => said("agent").at(-1)).toContain("WORKFLOWS");
});

test("a turn Codex started by itself is over in the log too, so a restart doesn't count it as cut off", async () => {
  const { agents, activity, id } = await setup();
  const turnLines = () => activity.events(id).flatMap((e) => (e.type === "background_task" ? [e.state] : []));
  await agents.prompt(id, "own turn");
  await expect.poll(turnLines).toEqual(["running", "completed"]);
  const started = activity.events(id).findIndex((e) => e.type === "background_task");
  expect(rebuild(activity.events(id).slice(0, started + 1)).turn.own).toBeDefined();
  expect(agents.get(id)?.state).toBe("idle");
  expect(rebuild(activity.events(id)).turn.current).toBeUndefined();
  expect(lostTasks(activity.events(id))).toEqual([]);
});
