import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoosestMode } from "@meatspace/shared";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { claudeCli } from "../agents/cli/claude";
import { spawnAgent } from "../agents/holder/process";
import type { HolderMessage, Outcome } from "../agents/holder/protocol";
import { fakeAgentCommand } from "../agents/testing/fake";
import { runHolder } from "../agents/testing/holder";
import { linesOf } from "../machines/holder-api";
import type { Head } from "../machines/holder-says";
import { ClaudeSession } from "./agent-rules";
import { type AgentStarters, type AgentsHere, AgentsInHere, agentsApart } from "./agents";
import { forget, keepOwner } from "./config";
import { HeldAgents } from "./held-agents";

// What a server says to a machine's agents, as one would that doesn't keep to anything.

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "held-agents-")));

/** What runs the agents: the client, or a process of its own. */
const KINDS = ["in the client", "apart"] as const;
type Kind = (typeof KINDS)[number];

async function runs(kind: Kind): Promise<AgentsHere> {
  const [folder, agent] = [temp(), temp()];
  if (kind === "in the client") {
    const agents = new AgentsInHere(() => spawnAgent(fakeAgentCommand(agent)));
    onTestFinished(() => agents.close());
    return agents;
  }
  const holder = await runHolder(folder, () => fakeAgentCommand(agent), { needsModes: true, againMs: 50 });
  onTestFinished(() => holder.stop());
  return agentsApart(folder);
}

async function machine(kind: Kind, loosestMode: LoosestMode = "acceptEdits") {
  const [dir, work] = [temp(), temp()];
  const config = { loosestMode };
  keepOwner(dir, "first");
  const starters: AgentStarters = {
    claude: {
      rules: { session: ClaudeSession, folders: () => [work], loosestMode: () => config.loosestMode },
    },
  };
  const held = new HeldAgents(await runs(kind), { dir, config: () => config, starters });
  await held.start();
  return { held, config, dir, work, starters };
}

/** A server that's attached: says things, and hears what comes back. */
async function attach({ held }: { held: HeldAgents }) {
  let input!: ReadableStreamDefaultController<Uint8Array>;
  const res = await held.attach(
    new ReadableStream({
      start: (c) => {
        input = c;
      },
    }),
  );
  const lines = linesOf(res.body as unknown as AsyncIterable<Uint8Array>);
  const head: Head = JSON.parse((await lines.next()).value as string);
  const heard: HolderMessage[] = [];
  let over = false;
  void (async () => {
    for await (const line of lines) heard.push(JSON.parse(line));
    over = true;
  })();
  let last = 0;
  const say = (message: unknown) => input.enqueue(Buffer.from(`${JSON.stringify(message)}\n`));
  /** Has it do something, and gives what that came to. */
  const ask = async (command: object) => {
    const id = `c${++last}-${Math.random()}`;
    say({ command: { id, ...command } });
    return vi.waitFor(() => {
      const ends = heard.map((m) => (m.type === "event" ? m.event : m));
      const end = ends.find((m) => m.type === "done" && m.command === id);
      if (!end) throw new Error("not done");
      return (end as { outcome: Outcome }).outcome as { result?: Record<string, unknown>; error?: { message: string } };
    }, 10_000);
  };
  const startAgent = async (cwd: string) => {
    const adapter = `a-${Math.random()}`;
    say({ command: { id: adapter, type: "adapter_start", cli: "claude", clientCapabilities: {} } });
    await vi.waitFor(() => expect(heard).toContainEqual(expect.objectContaining({ type: "done", command: adapter })));
    const params = { cwd, mcpServers: [], ...JSON.parse(JSON.stringify(claudeCli.sessionParams({ cwd }))) };
    return { adapter, params };
  };
  return { head, heard, say, ask, startAgent, isOver: () => over, close: () => input.close() };
}

describe.each(KINDS)("the agents run %s", (kind) => {
  test("what the machine doesn't allow is refused, and everything else goes on", async () => {
    const box = await machine(kind);
    const server = await attach(box);
    const { adapter, params } = await server.startAgent(box.work);
    const refused = async (command: object, why: RegExp) =>
      expect((await server.ask(command)).error?.message).toMatch(why);

    await refused(
      { type: "start", adapter, params: { ...params, cwd: "/etc" } },
      /isn't in a folder this machine allows/,
    );
    const loose = { claudeCode: { options: { permissionMode: "bypassPermissions" } } };
    await refused({ type: "start", adapter, params: { ...params, _meta: loose } }, /./);
    await refused({ type: "start", adapter: "another", params }, /isn't running/);
    await refused({ type: "adapter_request", adapter, method: "auth/logout", params: {} }, /doesn't take auth\/logout/);
    await refused({ type: "write_file", path: "/etc/passwd" }, /doesn't take that write_file/);

    const { result } = await server.ask({ type: "start", adapter, params });
    const session = (result as { sessionId: string }).sessionId;
    const to = { adapter, session };
    expect((await server.ask({ type: "set_mode", ...to, modeId: "acceptEdits" })).error).toBeUndefined();
    await refused({ type: "set_mode", ...to, modeId: "auto" }, /./);
    await refused(
      { type: "set_option", ...to, configId: "mode", value: "bypassPermissions" },
      /doesn't take that option/,
    );
    for (const type of ["prompt", "steer"])
      for (const block of [
        { type: "text", text: "/config" },
        { type: "resource_link", uri: "/config a=b" },
      ])
        await refused({ type, ...to, prompt: [block] }, /works only on the machine itself/);
    expect(
      (await server.ask({ type: "prompt", ...to, prompt: [{ type: "text", text: "hello" }] })).error,
    ).toBeUndefined();
    // What could be large or do something isn't kept with the refusal.
    expect(JSON.stringify(server.heard)).not.toContain("/etc/passwd");
  });

  test("an answer that would loosen the machine's limit is a no", async () => {
    const box = await machine(kind, "default");
    const server = await attach(box);
    const { adapter, params } = await server.startAgent(box.work);
    const { result } = await server.ask({ type: "start", adapter, params });
    const session = (result as { sessionId: string }).sessionId;
    const to = { adapter, session };
    await server.ask({ type: "set_mode", ...to, modeId: "default" });
    const asked = (text: string) => {
      const from = server.heard.length;
      server.say({ command: { id: text, type: "prompt", ...to, prompt: [{ type: "text", text }] } });
      return vi.waitFor(() => {
        for (const m of server.heard.slice(from))
          if (m.type === "event" && m.event.type === "request") return m.event.request as unknown as string;
        throw new Error("it asked nothing");
      });
    };
    const answer = async (text: string, optionId: string) => {
      const request = await asked(text);
      server.say({
        command: {
          id: `answer ${text}`,
          type: "answer",
          session,
          request,
          answer: { outcome: { outcome: "selected", optionId } },
        },
      });
      await vi.waitFor(() =>
        expect(server.heard).toContainEqual(
          expect.objectContaining({ event: expect.objectContaining({ type: "done", command: text }) }),
        ),
      );
      return JSON.stringify(server.heard);
    };
    expect(await answer("edit /a", "bypassPermissions")).toContain("didn't edit /a");
    expect(await answer("edit /b", "allow-once")).toContain('"edited /b"');
  });

  test("a server that comes again takes the place of its own older connection, and a line that's nothing ends one", async () => {
    const box = await machine(kind);
    const first = await attach(box);
    const { adapter } = await first.startAgent(box.work);
    const second = await attach(box);
    await vi.waitFor(() => expect(first.isOver()).toBe(true));
    expect(second.head.snapshot.adapters).toMatchObject([{ adapter }]);
    second.say("nothing it knows");
    await vi.waitFor(() => expect(second.isOver()).toBe(true));
    // Letting go ends no agent.
    expect((await attach(box)).head.snapshot.adapters).toMatchObject([{ adapter }]);
  });

  test("another owner, another limit and no word of either end what runs, before anyone attaches", async () => {
    const box = await machine(kind);
    const first = await attach(box);
    await first.startAgent(box.work);
    const { holder } = first.head;
    box.config.loosestMode = "default";
    const second = await attach(box);
    expect(second.head.holder).not.toBe(holder);
    expect(second.head.snapshot.adapters).toEqual([]);
    await second.startAgent(box.work);
    writeFileSync(join(box.dir, "agents-for.json"), "{");
    expect((await attach(box)).head.snapshot.adapters).toEqual([]);
  });

  test("an adapter's id can't come again as the other CLI's, whose sessions would go by the wrong rules", async () => {
    const box = await machine(kind);
    box.starters.codex = { rules: { session: ClaudeSession, folders: () => [box.work], loosestMode: () => "default" } };
    const server = await attach(box);
    const { adapter } = await server.startAgent(box.work);
    await server.ask({ type: "adapter_stop", adapter });
    // More than what runs the agents remembers the ids of.
    for (let i = 0; i < 1100; i++)
      server.say({ command: { id: `f${i}`, type: "cancel", adapter: "none", session: "none" } });
    server.say({ command: { id: adapter, type: "adapter_start", cli: "codex", clientCapabilities: {} } });
    await vi.waitFor(() => {
      const ends = server.heard.filter((m) => m.type === "done" && m.command === adapter);
      expect(JSON.stringify(ends.at(-1))).toContain("another CLI's");
    }, 10_000);
  });

  test("a machine that's let go ends what ran for the same server too, though it was out of reach then", async () => {
    const box = await machine(kind);
    const { holder } = (await attach(box)).head;
    forget(box.dir);
    keepOwner(box.dir, "first");
    const next = await attach(box);
    expect(next.head.snapshot.adapters).toEqual([]);
    expect(next.head.holder).toBe(holder);
    await next.startAgent(box.work);
    forget(box.dir);
    keepOwner(box.dir, "first");
    expect((await attach(box)).head.holder).not.toBe(holder);
  });

  test("a session in a looser mode than the machine allows gets nothing to do, however it got there", async () => {
    const box = await machine(kind, "acceptEdits");
    const server = await attach(box);
    const { adapter, params } = await server.startAgent(box.work);
    const { result } = await server.ask({ type: "start", adapter, params });
    const to = { adapter, session: (result as { sessionId: string }).sessionId };
    await server.ask({ type: "set_mode", ...to, modeId: "acceptEdits" });
    const go = (type: string) => server.ask({ type, ...to, prompt: [{ type: "text", text: "hello" }] });
    expect((await go("prompt")).error).toBeUndefined();
    // Tightened, and nobody has ended them yet.
    box.config.loosestMode = "default";
    for (const type of ["prompt", "steer"]) {
      const end = await go(type);
      expect(end.error?.message).toMatch(/isn't allowed here/);
    }
    // Whatever the server itself says is allowed.
    const own = { ...to, prompt: [{ type: "text", text: "hello" }], modes: "any" };
    expect((await server.ask({ type: "prompt", ...own })).error?.message).toMatch(/isn't allowed here/);
    await server.ask({ type: "set_mode", ...to, modeId: "default" });
    expect((await go("prompt")).error).toBeUndefined();
  });
});
