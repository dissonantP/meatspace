import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { AgentManager } from "./manager";
import { Registry, type SessionRecord } from "./registry";
import { withFreshModels } from "./shared-models";
import { fakeAgentCommand, makeTestAgents } from "./testing/fake";

const models = (current: string, ...values: string[]) => ({
  current,
  options: values.map((value) => ({ value, name: value })),
});
const record = (patch: Partial<SessionRecord>): SessionRecord => ({
  id: "s",
  cwd: "/",
  title: "t",
  createdAt: "2026-01-01T00:00:00.000Z",
  ...patch,
});
const values = (m: { options: { value: string }[] } | undefined) => m?.options.map((o) => o.value);

test("takes the new list, keeping its own selection and not another session's pinned model", () => {
  const offered = withFreshModels(
    record({
      model: "claude-old-1",
      offered: { model: models("opus", "opus", "fable", "claude-old-1", "claude-old-2") },
    }),
    // Its pinned models aren't shared, whether or not it's on them now.
    { model: models("opus", "opus", "new", "claude-old-3") },
  );
  expect(values(offered?.model)).toEqual(["opus", "new", "fable", "claude-old-1"]);
  expect(offered?.model?.current).toBe("opus");
});

test("takes thinking levels only from a session on the same model", () => {
  const old = record({ offered: { model: models("opus", "opus"), effort: models("high", "low", "high") } });
  const other = withFreshModels(old, { model: models("sonnet", "opus", "sonnet"), effort: models("max", "max") });
  expect(values(other?.effort)).toEqual(["low", "high"]);
  const same = withFreshModels(old, { model: models("opus", "opus"), effort: models("low", "low", "high", "max") });
  expect(same?.effort?.current).toBe("high");
  expect(values(same?.effort)).toEqual(["low", "high", "max"]);
  expect(withFreshModels(old, { model: models("opus", "opus") })?.effort).toBeUndefined();
});

const running: AgentManager[] = [];
afterEach(async () => {
  for (const agents of running.splice(0)) await agents.close();
});

test("a session that isn't loaded offers an upgraded agent's models once another loads on its host", async () => {
  const { agents: before, roles, activity, dir } = makeTestAgents();
  const asleep = (await before.create(dir)).id;
  const elsewhere = (await before.create(dir)).id;
  await before.close();
  // Another host has its own agent, so its sessions keep their list.
  new Registry(dir).update(elsewhere, { host: "other" });

  writeFileSync(join(dir, "models.json"), JSON.stringify(["opus-next"]));
  const registry = new Registry(dir);
  const agents = new AgentManager({
    registry,
    roles,
    roots: [dir],
    command: fakeAgentCommand(dir),
    record: activity.record,
    history: (id) => activity.events(id),
  });
  running.push(agents);
  const shown = await agents.view(asleep);
  await agents.create(dir);

  expect(values(agents.get(asleep)?.model)).toContain("opus-next");
  expect(values(shown.session.model)).toContain("opus-next");
  expect(values(agents.get(elsewhere)?.model)).not.toContain("opus-next");

  await agents.setModel(asleep, "opus-next");
  expect((await agents.wake(asleep)).model?.current).toBe("opus-next");
});
