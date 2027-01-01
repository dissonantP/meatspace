import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Usage } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import { RoleStore } from "../roles/store";
import { HeldTurns } from "./held";
import { HostError } from "./host-exec";
import { LIMIT_RESUME_PROMPT, LimitResumer, ResumeAfterLimitSetting } from "./limit";
import { AgentManager } from "./manager";
import { Registry } from "./registry";
import { fakeAgentCommand } from "./testing/fake";

const running: AgentManager[] = [];
afterEach(async () => {
  for (const agents of running.splice(0)) await agents.close();
});

const tmp = () => mkdtempSync(join(tmpdir(), "meatspace-limit-"));
const at = (ms: number) => new Date(ms).toISOString();
const HOUR = 3600_000;

/** A server with a fake clock and usage; pass an earlier one's dirs to simulate a restart. */
function makeServer(dirs = { config: tmp(), transcripts: tmp(), projects: tmp() }, clock = { now: 1_800_000_000_000 }) {
  const activity = new ActivityLog(dirs.config);
  const state = { enabled: true, usage: {} as Usage };
  const registry = new Registry(dirs.config);
  const claudeDir = join(dirs.config, "claude");
  const held = new HeldTurns({ dataDir: dirs.config, registry, claudeDir, codexHome: join(dirs.config, "cx") });
  const agents = new AgentManager({
    registry,
    held,
    roles: new RoleStore(join(dirs.config, "claude", "agents"), dirs.config),
    roots: [dirs.projects],
    command: fakeAgentCommand(dirs.transcripts),
    record: activity.record,
    history: (id) => activity.events(id),
    now: () => clock.now,
    resumeAfterLimit: () => state.enabled,
  });
  running.push(agents);
  const resumer = new LimitResumer({
    agents,
    enabled: () => state.enabled,
    usage: async () => state.usage,
    failed: (_id, _text, e) => {
      throw e;
    },
    gapMs: 5,
    now: () => clock.now,
    sleep: async () => {},
  });
  const prompts = (id: string) => activity.events(id).flatMap((e) => (e.type === "prompt" ? [e.text] : []));
  const resumed = (id: string) => prompts(id).filter((t) => t.endsWith(LIMIT_RESUME_PROMPT)).length;
  /** Sends `text` and waits for its turn to end. */
  const turn = async (id: string, text: string) => {
    await agents.prompt(id, text, { fromUser: true });
    await vi.waitFor(() => expect(agents.get(id)?.state).toBe("idle"));
  };
  const create = async () => (await agents.create(dirs.projects)).id;
  return { dirs, clock, state, agents, held, resumer, resumed, turn, create };
}

test("a turn the limit cut off is resumed once, after the reset", async () => {
  const s = makeServer();
  const [cut, fine] = [await s.create(), await s.create()];
  await s.turn(fine, "hello");
  await s.turn(cut, `limit ${at(s.clock.now + HOUR)}`);
  await s.resumer.tick();
  expect(s.resumed(cut)).toBe(0);
  s.clock.now += HOUR + 1;
  await s.resumer.tick();
  await vi.waitFor(() => expect(s.agents.get(cut)?.state).toBe("idle"));
  await s.resumer.tick();
  expect([s.resumed(cut), s.resumed(fine)]).toEqual([1, 0]);
});

test("a held turn the limit cut off isn't held until it's carried on", async () => {
  const s = makeServer();
  const id = await s.create();
  const carried = vi.spyOn(s.held, "carryOn");
  // This server serves no tools, without which nothing counts as holdable.
  vi.spyOn(s.agents as unknown as { holdable: () => Promise<boolean> }, "holdable").mockResolvedValue(true);
  await s.agents.prompt(id, `limit ${at(s.clock.now + HOUR)}`, { hold: { to: ["reply:x"] } });
  await vi.waitFor(() => expect(s.agents.get(id)?.state).toBe("idle"));
  expect(s.held.of(id)).toBeUndefined();
  s.clock.now += HOUR + 1;
  await s.resumer.tick();
  await vi.waitFor(() => expect(carried).toHaveBeenCalledWith(id, { to: ["reply:x"] }));
  await vi.waitFor(() => expect(s.agents.get(id)?.state).toBe("idle"));
  expect(s.held.carried(id)).toBeUndefined();
});

test("survives a restart and sleep, and waits for a weekly limit that's still used up", async () => {
  const first = makeServer();
  const id = await first.create();
  await first.turn(id, "limit");
  await first.agents.sleepNow(id);
  await first.agents.close();
  const s = makeServer(first.dirs, first.clock);
  s.state.usage = { fiveHour: { percent: 3 }, weekly: { percent: 100, resetsAt: at(s.clock.now + 24 * HOUR) } };
  await s.resumer.tick();
  s.clock.now += 2 * HOUR;
  await s.resumer.tick();
  expect(s.resumed(id)).toBe(0);
  s.clock.now += 23 * HOUR;
  s.state.usage = {};
  await s.resumer.tick();
  expect(s.resumed(id)).toBe(1);
});

test("an agent stopped, or with a turn since, is left alone", async () => {
  const s = makeServer();
  const [stopped, moved] = [await s.create(), await s.create()];
  await s.turn(stopped, "limit");
  await s.turn(moved, "limit");
  await s.agents.cancel(stopped);
  await s.turn(moved, "carry on");
  await s.resumer.tick();
  expect([s.resumed(stopped), s.resumed(moved)]).toEqual([0, 0]);
});

test("cut off again with no known reset, it waits an hour", async () => {
  const s = makeServer();
  const id = await s.create();
  await s.turn(id, "limit");
  await s.resumer.tick();
  expect(s.resumed(id)).toBe(1);
  await vi.waitFor(() => expect(s.agents.get(id)?.state).toBe("idle"));
  await s.turn(id, "limit");
  await s.resumer.tick();
  expect(s.resumed(id)).toBe(1);
  s.clock.now += HOUR + 1;
  await s.resumer.tick();
  expect(s.resumed(id)).toBe(2);
});

test("a turn Claude Code started itself that dies on the limit is resumed", async () => {
  const s = makeServer();
  const id = await s.create();
  await s.turn(id, "You've hit your weekly limit · resets Dec 27, 3pm (America/Los_Angeles)");
  await s.agents.autonomousBriefing(id);
  s.agents.autonomousTurnStopped(id, "rate_limit");
  await s.resumer.tick();
  expect(s.resumed(id)).toBe(1);
});

test("turned off, nothing is marked or resumed", async () => {
  const s = makeServer();
  const id = await s.create();
  s.state.enabled = false;
  await s.turn(id, "limit");
  s.state.enabled = true;
  await s.resumer.tick();
  expect(s.resumed(id)).toBe(0);
});

test("the setting is off until set, and keeps the rest of settings.json", () => {
  const dir = tmp();
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ sleepAfterMinutes: 5 }));
  const setting = new ResumeAfterLimitSetting(dir);
  expect(setting.get()).toBe(false);
  expect(setting.set(true)).toBe(true);
  expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).toEqual({
    sleepAfterMinutes: 5,
    resumeAfterLimit: true,
  });
});

test("each CLI's sessions wait for their own plan, and Codex's for one that says something", async () => {
  const usage: Record<string, Usage> = { claude: { weekly: { percent: 100 } }, codex: {} };
  const resumed: string[] = [];
  const resumer = new LimitResumer({
    agents: {
      limitCutOffs: () => [{ id: "a" }, { id: "x", cli: "codex" as const }],
      deferLimitResume: () => {},
      clearLimitCutOff: () => {},
      resumeCutOff: async (id) => void resumed.push(id),
    },
    enabled: () => true,
    usage: async (cli) => usage[cli] as Usage,
    failed: () => {},
    gapMs: 0,
    sleep: async () => {},
  });
  await resumer.tick();
  expect(resumed).toEqual([]);
  usage.codex = { fiveHour: { percent: 10 } };
  await resumer.tick();
  expect(resumed).toEqual(["x"]);
});

test("a session on another machine waits for that machine's plan, also while it's away", async () => {
  const resumed: string[] = [];
  let there: Usage | undefined;
  const resumer = new LimitResumer({
    agents: {
      limitCutOffs: () => [{ id: "a", host: "box" }],
      deferLimitResume: () => {},
      clearLimitCutOff: () => {},
      resumeCutOff: async (id) => void resumed.push(id),
    },
    enabled: () => true,
    usage: async (_, host) => {
      if (host !== "box") return {};
      if (!there) throw new HostError("away");
      return there;
    },
    failed: () => {},
    gapMs: 0,
    sleep: async () => {},
  });
  await resumer.tick();
  there = { fiveHour: { percent: 100 } };
  await resumer.tick();
  expect(resumed).toEqual([]);
  there = { fiveHour: { percent: 2 } };
  await resumer.tick();
  expect(resumed).toEqual(["a"]);
});
