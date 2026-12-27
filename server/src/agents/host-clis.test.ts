import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCliId } from "@meatspace/shared";
import { expect, test, vi } from "vitest";
import { Chain } from "../chain/chain";
import { InboxStore } from "../chain/inbox";
import { chatOnly } from "../machines/levels";
import { RoleStore } from "../roles/store";
import { SpaceStore } from "../spaces/store";
import { claudeCli } from "./cli/claude";
import { spawnAgent } from "./holder/process";
import { type AgentEvent, AgentManager, HostError } from "./manager";
import { Registry } from "./registry";
import { fakeAgentCommand } from "./testing/fake";

// Each starts processes, which a loaded machine is slow at.
vi.setConfig({ testTimeout: 40_000 });

/** A manager with a machine `box` on which only the CLIs in `working` start. */
function setup(working: AgentCliId[], defaultCli: AgentCliId = "claude") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "host-clis-")));
  const box = { connected: true, started: [] as AgentCliId[] };
  const agents = new AgentManager({
    registry: new Registry(dir),
    roles: new RoleStore(join(dir, "claude", "agents"), dir),
    roots: [dir],
    command: fakeAgentCommand(dir),
    codex: { cli: { ...claudeCli, id: "codex" }, command: fakeAgentCommand(dir) },
    record: () => undefined,
    defaultCli: () => defaultCli,
    hosts: {
      box: {
        roots: [dir],
        resolveFolder: (path) => path,
        machine: {
          connected: () => box.connected,
          spawn: (cli) => {
            box.started.push(cli);
            return spawnAgent(working.includes(cli) ? fakeAgentCommand(dir) : { command: "false", args: [] });
          },
          codex: { ...claudeCli, id: "codex" },
          // Not used here.
          work: undefined as never,
          records: undefined as never,
          attach: () => Promise.reject(new Error("no files")),
        },
      },
    },
  });
  const events: AgentEvent[] = [];
  agents.on((e) => void events.push(e));
  void agents.goOn();
  const info = () => agents.hostInfo().find((h) => h.name === "box");
  return { dir, agents, box, events, info };
}

test("a machine with only Codex is online, and is again after a reconnect with its process still running", async () => {
  const { agents, box, events, info } = setup(["codex"]);
  await agents.reach("box");
  expect(box.started).toEqual(["claude", "codex"]);
  expect(info()).toMatchObject({ connected: true });
  expect(info()?.error).toBeUndefined();
  expect(agents.offline("box")).toBe(false);

  box.connected = false;
  await agents.machineChanged("box");
  expect(info()).toMatchObject({ connected: false, error: "box's client isn't connected" });
  events.length = 0;
  box.connected = true;
  await agents.machineChanged("box");
  expect(info()).toMatchObject({ connected: true });
  expect(info()?.error).toBeUndefined();
  expect(events).toEqual([{ type: "host_up", host: "box" }]);
  expect(box.started).toEqual(["claude", "codex"]);
  await agents.close();
});

test("a host is offline only when neither CLI starts, and reaching it starts the default one first", async () => {
  const none = setup([]);
  await expect(none.agents.reach("box")).rejects.toThrow(HostError);
  expect(none.info()).toMatchObject({ connected: false, error: expect.any(String) });
  await none.agents.close();

  const both = setup(["claude", "codex"], "codex");
  await both.agents.reach("box");
  expect(both.box.started).toEqual(["codex"]);
  await both.agents.close();
});

test("a message waiting for one CLI's session is delivered once that CLI starts, with the other's up", async () => {
  const working: AgentCliId[] = ["claude", "codex"];
  const { dir, agents } = setup(working);
  const spaces = new SpaceStore(dir, () => ({}));
  const inbox = new InboxStore(dir);
  const chain = new Chain({ spaces, agents, inbox, record: () => undefined, levels: chatOnly() });
  const stop = chain.start();
  const { id } = await agents.create(dir, { host: "box" });
  await agents.create(dir, { host: "box", cli: "codex" });
  await agents.prompt(id, "crash");
  await vi.waitFor(() => expect(agents.get(id)?.state).toBe("dead"), { timeout: 20_000 });

  working.splice(0, 1);
  await chain.fromUser(id, "later");
  expect(inbox.next(id)?.text).toBe("later");
  await vi.waitFor(() => expect(chain.failureOf(id)).toBeDefined(), { timeout: 20_000 });
  working.push("claude");
  await chain.retry();
  await vi.waitFor(() => expect(inbox.next(id)).toBeUndefined(), { timeout: 20_000 });
  stop();
  await agents.close();
});
