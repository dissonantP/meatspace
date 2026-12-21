import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ActivityLog } from "../activity/log";
import { RoleStore } from "../roles/store";
import { AgentManager, type AgentManagerOptions } from "./manager";
import { Registry } from "./registry";
import { fakeAgentCommand } from "./testing/fake";

// A user's message never waits for a briefing: it carries the one written ahead, or a plain one at once (tasks 300, 302, 395).

const running: AgentManager[] = [];
afterEach(async () => {
  for (const agents of running.splice(0)) await agents.close();
});

function makeAgents(opts: Pick<AgentManagerOptions, "brief">) {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-briefing-ahead-"));
  const activity = new ActivityLog(dir);
  const agents = new AgentManager({
    registry: new Registry(dir),
    roles: new RoleStore(join(dir, "claude", "agents"), dir),
    roots: [dir],
    command: fakeAgentCommand(dir),
    record: activity.record,
    history: (id) => activity.events(id),
    ...opts,
  });
  running.push(agents);
  return { agents, dir, activity };
}

/** A briefing that takes `ms` to write; each call writes a new one. */
const slowBriefing = (ms: number) => {
  const taken: string[] = [];
  let n = 0;
  const brief = () =>
    new Promise<{ text: string; accept: () => void }>((resolve) => {
      const text = `BRIEFING ${++n}`;
      setTimeout(() => resolve({ text, accept: () => taken.push(text) }), ms);
    });
  return { brief, taken };
};

const promptsOf = (activity: ActivityLog, id: string) =>
  activity.events(id).flatMap((e) => (e.type === "prompt" ? [e.text] : []));

const idle = (agents: AgentManager, id: string) =>
  vi.waitFor(() => expect(agents.get(id)?.state).toBe("idle"), { timeout: 5000 });

test("the user's prompt never waits for a briefing: with none ready it goes at once with the plain one, and the slow one isn't taken", async () => {
  const slow = slowBriefing(400);
  const plain: string[] = [];
  const brief = (_id: string, o?: { plain?: boolean }) =>
    o?.plain ? Promise.resolve({ text: "PLAIN", accept: () => plain.push("PLAIN") }) : slow.brief();
  const { agents, dir, activity } = makeAgents({ brief });
  const { id } = await agents.create(dir);
  const started = Date.now();
  await agents.prompt(id, "hello", { fromUser: true });
  expect(Date.now() - started).toBeLessThan(300);
  expect(promptsOf(activity, id)).toEqual(["PLAIN\n\nhello"]);
  expect(plain).toEqual(["PLAIN"]);
  expect(slow.taken).toEqual([]);
});

test("a briefing written while the session is idle goes on top of the user's next prompt", async () => {
  const slow = slowBriefing(50);
  const { agents, dir, activity } = makeAgents({ brief: slow.brief });
  const { id } = await agents.create(dir);
  await agents.prompt(id, "one", { fromUser: true });
  await idle(agents, id);
  await new Promise((r) => setTimeout(r, 150));
  await agents.prompt(id, "two", { fromUser: true });
  expect(promptsOf(activity, id).at(-1)).toMatch(/^BRIEFING \d\n\ntwo$/);
});

test("an agent's prompt still waits for its briefing", async () => {
  const slow = slowBriefing(100);
  const { agents, dir, activity } = makeAgents({ brief: slow.brief });
  const { id } = await agents.create(dir);
  await agents.prompt(id, "from an agent");
  expect(promptsOf(activity, id)).toEqual(["BRIEFING 1\n\nfrom an agent"]);
});
