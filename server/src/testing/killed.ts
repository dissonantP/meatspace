import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { type AgentSession, InboxEntryList, Space } from "@meatspace/shared";
import { beforeAll, expect, onTestFinished, test, vi } from "vitest";
import { UPDATE_WAITS } from "../agents/holder/places";
import { fakeAgentCommand } from "../agents/testing/fake";
import { runHolder } from "../agents/testing/holder";
import { makeTestConfig, TEST_PASSWORD } from "../auth/testing";
import { ClaudeSession } from "../client/agent-rules";
import { agentsApart } from "../client/agents";
import { saveClientConfig } from "../client/config";
import { run } from "../client/run";
import { fakeBox } from "../machines/testing/box";

// The built server killed at each point of a prompt, a turn's end and a tool call, while its agents go on in a process of
// their own; and what the next one makes of it.

const server = resolve(import.meta.dirname, "../..");

/** To be called by each file that uses `machine`. */
export const buildServer = () =>
  beforeAll(() => {
    execFileSync("npm", ["run", "build"], { cwd: server, stdio: "ignore" });
  }, 60_000);

/**
 * Where the server ends: when it writes `text` to a file whose path has `file` in it, or sends what runs the agents a
 * command of the type `sends`; just before that or just after. `without` is what the text mustn't have.
 */
type Point = { when: "before" | "after" } & ({ file: string; text: string; without?: string } | { sends: string });

/** Loaded into the server: SIGKILLs it at the point in the file KILL_AT names, once that's there. */
const KILLER = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const at = () => { try { return JSON.parse(readFile(process.env.KILL_AT, "utf8")); } catch { return {}; } };
const readFile = fs.readFileSync;
const end = () => process.kill(process.pid, "SIGKILL");
const append = fs.appendFileSync;
fs.appendFileSync = (file, text, ...rest) => {
  const p = at();
  const here = p.file && String(file).includes(p.file) && String(text).includes(p.text) && !(p.without && String(text).includes(p.without));
  if (here && p.when === "before") end();
  append(file, text, ...rest);
  if (here) end();
};
syncBuiltinESMExports();
const stringify = JSON.stringify;
JSON.stringify = (value, ...rest) => {
  if (value?.command?.type) {
    const p = at();
    if (p.sends === value.command.type) {
      if (p.when === "before") end();
      // Sent by then, as a socket takes a short message at once.
      process.nextTick(end);
    }
  }
  return stringify(value, ...rest);
};
`;

/** A port nothing listens on: one picked at random can be taken, on a busy machine. */
const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

/**
 * A server and what runs its agents, with folders of their own; `elsewhere`: on another machine, with its client, under
 * the name `box` and at `level`. `runsOn`: the id the server's own machine has, if settings.json gives it one.
 */
export async function machine(
  elsewhere = false,
  { box: name = "box", level = "full", runsOn = "", terminals = false } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "kill-"));
  const at = (name: string) => join(dir, name);
  for (const name of ["hold", "bin", "claude", "projects"]) mkdirSync(at(name), { mode: 0o700 });
  /** Has the server run this instead of the program `name`. */
  const program = (name: string, does: string) => {
    writeFileSync(at(`bin/${name}`), `#!/bin/sh\n${does}\n`);
    chmodSync(at(`bin/${name}`), 0o755);
  };
  // The server asks these for summaries, which would be real ones.
  for (const cli of ["claude", "codex"]) program(cli, "exit 1");
  writeFileSync(at("killer.mjs"), KILLER);
  const config = await makeTestConfig();
  // It clears away the old one's socket when it ends it for an update, before the new one has one.
  const holder = await runHolder(at("hold"), () => fakeAgentCommand(at("claude")));
  const host = elsewhere ? name : undefined;
  if (runsOn && !elsewhere) writeFileSync(join(config, "settings.json"), JSON.stringify({ runsOn }));
  if (elsewhere) {
    const box = fakeBox();
    saveClientConfig(box.dir, { folders: [at("projects")], terminals, loosestMode: "bypassPermissions" });
    const hosts = { [name]: { client: true, prefix: box.prefix, level } };
    writeFileSync(join(config, "settings.json"), JSON.stringify({ ...(runsOn && { runsOn }), hosts }));
    const rules = {
      session: ClaudeSession,
      folders: () => [at("projects")],
      loosestMode: () => "bypassPermissions" as const,
    };
    const stop = new AbortController();
    const client = run(box.dir, {
      log: () => undefined,
      signal: stop.signal,
      agents: agentsApart(at("hold")),
      starters: () => ({ claude: { rules } }),
    });
    onTestFinished(async () => {
      stop.abort();
      await client;
    });
  }
  let running: ChildProcess | undefined;
  onTestFinished(async () => {
    running?.kill("SIGKILL");
    await holder.stop();
    rmSync(dir, { recursive: true, force: true });
    rmSync(config, { recursive: true, force: true });
  });

  const start = async () => {
    const port = await freePort();
    const args = ["--import", at("killer.mjs"), "--enable-source-maps", join(server, "dist/main.js")];
    const child = spawn(process.execPath, [...args, ...(elsewhere ? [] : ["--agents", at("hold")])], {
      env: {
        ...process.env,
        PATH: `${at("bin")}${delimiter}${process.env.PATH}`,
        KILL_AT: at("kill.json"),
        MEATSPACE_CONFIG: config,
        MEATSPACE_ADDR: `127.0.0.1:${port}`,
        MEATSPACE_PROJECTS: at("projects"),
        MEATSPACE_CLAUDE_DIR: at("claude"),
        MEATSPACE_HC_SOCKET: at("none"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    running = child;
    let out = "";
    for (const from of [child.stdout, child.stderr]) from?.setEncoding("utf8").on("data", (s: string) => (out += s));
    const ended = once(child, "exit");
    await vi.waitFor(
      () => {
        if (!out.includes("meatspace on")) throw new Error(`not up: ${out}`);
      },
      // On a busy machine it can take long.
      { timeout: 30_000, interval: 50 },
    );
    const base = `http://127.0.0.1:${port}`;
    const headers: Record<string, string> = { "content-type": "application/json", origin: base };
    const login = await fetch(`${base}/api/login`, {
      method: "POST",
      headers,
      body: JSON.stringify({ password: TEST_PASSWORD }),
    });
    headers.cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const call = async (path: string, body?: unknown, method = "POST") => {
      const res = await fetch(`${base}/api${path}`, {
        headers,
        ...(body !== undefined && { method, body: JSON.stringify(body) }),
      });
      if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
      const text = await res.text();
      return text ? JSON.parse(text) : undefined;
    };
    if (elsewhere)
      await vi.waitFor(
        async () => {
          const hosts = (await call("/hosts")) as { name: string; connected: boolean }[];
          if (!hosts.find(({ name }) => name === host)?.connected) throw new Error(`the machine isn't there: ${out}`);
        },
        { timeout: 15_000, interval: 50 },
      );
    return {
      call,
      output: () => out,
      createSpace: async (name: string) =>
        Space.parse(await call("/spaces", { name, ...(host && { settings: { host } }) })),
      prompt: (space: string, text: string) => call(`/spaces/${space}/agent/prompt`, { text }),
      agent: async (space: string) => {
        const session = (await call(`/spaces/${space}/agent`)) as AgentSession | null;
        if (!session) throw new Error("no agent yet");
        return session;
      },
      idle: (space: string) =>
        vi.waitFor(async () => {
          const session = (await call(`/spaces/${space}/agent`)) as AgentSession | null;
          if (session?.state !== "idle") throw new Error(`${session?.state}: ${out}`);
          return session;
        }, 20_000),
      /** Stops it as systemd does, and waits until it ended. */
      stopped: async () => {
        child.kill("SIGTERM");
        await ended;
      },
      /** Has it end there, and waits until it did. */
      killedAt: async (point: Point, by: () => Promise<unknown>) => {
        writeFileSync(at("kill.json"), JSON.stringify(point));
        await by().catch(() => undefined);
        const late = AbortSignal.timeout(6_000);
        await Promise.race([ended, once(late, "abort").then(() => Promise.reject(new Error(`not killed: ${out}`)))]);
        rmSync(at("kill.json"));
      },
    };
  };
  const log = (session: string) => {
    const file = join(config, "data/log", `${session}.jsonl`);
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    return lines.map((line) => JSON.parse(line) as { type: string } & Record<string, unknown>);
  };
  const toolCalls = () => {
    const file = join(config, "data/tool-calls.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  };
  /** Ends the server and all its agents at once, as a power cut does. */
  const reboot = async () => {
    const child = running;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
    await holder.restart();
  };
  /** Leaves the mark install.sh does for a new version of what runs the agents. */
  const updateAgents = () => {
    writeFileSync(at(`hold/${UPDATE_WAITS}`), "");
    utimesSync(at(`hold/${UPDATE_WAITS}`), 1000, 1000);
  };
  return { start, log, toolCalls, program, reboot, updateAgents, config };
}

export type Machine = Awaited<ReturnType<typeof machine>>;
export type Server = Awaited<ReturnType<Machine["start"]>>;

const UNKNOWN = /may have been done/;

/** What the agent said, a string per message, as its log has it. */
export const said = (m: Machine, session: string) =>
  m.log(session).flatMap((e) => (e.type === "message" && e.role === "agent" ? [String(e.text)] : []));
export const count = (m: Machine, session: string, type: string) =>
  m.log(session).filter((e) => e.type === type).length;

/** The tests of that; `elsewhere`: with the agents on another machine. */
export function killedAnywhere(elsewhere: boolean) {
  buildServer();
  const prompts: [string, Point, number][] = [
    // Nobody was told that it arrived.
    ["before it's written down", { when: "before", file: "/log/", text: "second one" }, 0],
    ["when it's written down", { when: "after", file: "/log/", text: "second one" }, 1],
    ["before it's sent", { when: "before", sends: "prompt" }, 1],
    ["when it's sent", { when: "after", sends: "prompt" }, 1],
    ["before its turn's end is written down", { when: "before", file: "/log/", text: '"turn_end"' }, 1],
  ];

  test.each(prompts)(
    "a prompt, with the server killed %s, is answered once",
    { timeout: 60_000 },
    async (_, point, times) => {
      const m = await machine(elsewhere);
      const first = await m.start();
      const { id: space } = await first.createSpace("Work");
      await first.prompt(space, "first one");
      const { id } = await first.idle(space);
      await first.killedAt(point, () => first.prompt(space, "second one"));
      const next = await m.start();
      await next.idle(space);
      expect(said(m, id).filter((text) => text.includes("second one"))).toHaveLength(times);
      expect(count(m, id, "turn_end")).toBe(1 + times);
      expect(count(m, id, "turn_told")).toBe(1 + times);
      // And it goes on as before.
      await next.prompt(space, "third one");
      await vi.waitFor(() => expect(said(m, id).join()).toContain("third one"), 10_000);
    },
  );

  const steers: [string, Point, number][] = [
    // Nobody was told that it arrived.
    ["before it's written down", { when: "before", file: "/log/", text: '"steer_sent"' }, 0],
    ["when it's written down", { when: "after", file: "/log/", text: '"steer_sent"' }, 1],
    ["before it's sent", { when: "before", sends: "steer" }, 1],
    ["when it's sent", { when: "after", sends: "steer" }, 1],
    ["before it's written down that the agent took it", { when: "before", file: "/log/", text: '"steering":true' }, 1],
    ["when that's written down", { when: "after", file: "/log/", text: '"steering":true' }, 1],
  ];

  test.each(
    steers.flatMap(([name, point, times]) => [
      ["straight", name, point, times] as const,
      ["from the inbox", name, point, times] as const,
    ]),
  )(
    "a message sent into a turn %s, with the server killed %s, arrives once",
    { timeout: 60_000 },
    async (how, _, point, times) => {
      const m = await machine(elsewhere);
      const first = await m.start();
      const { id: space } = await first.createSpace("Work");
      await first.prompt(space, "wait");
      const { id } = await vi.waitFor(async () => {
        const session = await first.agent(space);
        expect(session.state).toBe("running");
        return session;
      });
      const waiting = async (of: Server) => InboxEntryList.parse(await of.call(`/agents/sessions/${id}/inbox`));
      let send = () => first.call(`/spaces/${space}/agent/prompt`, { text: "now", steer: true });
      if (how === "from the inbox") {
        await first.prompt(space, "now");
        const [entry] = await waiting(first);
        send = () => first.call(`/spaces/${space}/agent/queue/${entry?.id}/send-now`, {});
      }
      await first.killedAt(point, send);
      const next = await m.start();
      if (!times) {
        expect((await next.agent(space)).state).toBe("running");
        await next.call(`/spaces/${space}/agent/prompt`, { text: "later", steer: true });
      }
      await next.idle(space);
      // What waited in the inbox goes after the turn then.
      const expected = times
        ? ["steered: now"]
        : how === "straight"
          ? ["steered: later"]
          : ["steered: later", "echo: now"];
      await vi.waitFor(() => expect(said(m, id)).toEqual(expected), 10_000);
      expect(m.log(id).filter((e) => e.type === "prompt" && e.steering)).toHaveLength(1);
      expect((await waiting(next)).filter((e) => !e.deliveredAt)).toEqual([]);
      await next.prompt(space, "after it");
      await vi.waitFor(() => expect(said(m, id).at(-1)).toBe("echo: after it"), 10_000);
      expect(said(m, id)).toHaveLength(expected.length + 1);
    },
  );

  const ends: [string, Point][] = [
    ["before it's written down", { when: "before", file: "/log/", text: '"turn_telling"' }],
    ["when it's written down", { when: "after", file: "/log/", text: '"turn_telling"' }],
    ["when everyone was told", { when: "before", file: "/log/", text: '"turn_told"' }],
    ["when it's written down that they were", { when: "after", file: "/log/", text: '"turn_told"' }],
  ];

  test.each(ends)(
    "a turn's end, with the server killed %s, is known to the schedule that waits for it, once",
    {
      timeout: 60_000,
    },
    async (_, point) => {
      const m = await machine(elsewhere);
      const first = await m.start();
      const { id: space } = await first.createSpace("Work");
      await first.prompt(space, "hello");
      await first.idle(space);
      const action = { kind: "prompt", text: "for the schedule" };
      const { id: task } = await first.call("/tasks", { name: "t", spaceId: space, schedule: "0 0 1 1 *", action });
      await first.killedAt(point, () => first.call(`/tasks/${task}/run`, {}));
      const next = await m.start();
      const ran = () => m.log(`task-${task}`).filter((e) => e.type === "task_run_ended");
      await vi.waitFor(
        () => expect(ran()).toMatchObject([{ outcome: "ok", output: expect.stringContaining("for the schedule") }]),
        10_000,
      );
      await next.idle(space);
      // It isn't told again by a third one either.
      await next.killedAt({ when: "before", sends: "prompt" }, () => next.prompt(space, "bye"));
      await (await m.start()).idle(space);
      expect(ran()).toHaveLength(1);
    },
  );

  const calls: [string, Point, number, RegExp][] = [
    ["before it's written down", { when: "before", file: "tool-calls", text: "create_space" }, 1, /spaceId/],
    ["when it's written down", { when: "after", file: "tool-calls", text: "create_space" }, 0, UNKNOWN],
    ["when it was done", { when: "before", file: "tool-calls", text: '"result"' }, 1, UNKNOWN],
    ["when its result is written down", { when: "after", file: "tool-calls", text: '"result"' }, 1, /spaceId/],
    ["before its answer goes", { when: "before", sends: "tool_answer" }, 1, /spaceId/],
    ["when its answer went", { when: "after", sends: "tool_answer" }, 1, /spaceId/],
  ];

  test.each(calls)(
    "a tool call, with the server killed %s, is never done twice",
    {
      timeout: 60_000,
    },
    async (_, point, times, answer) => {
      const m = await machine(elsewhere);
      const first = await m.start();
      const { id: space } = await first.createSpace("Work");
      await first.prompt(space, "hello");
      const { id } = await first.idle(space);
      await first.killedAt(point, () => first.prompt(space, `mcp create_space ${JSON.stringify({ name: "Made" })}`));
      const next = await m.start();
      await next.idle(space);
      await vi.waitFor(() => expect(said(m, id).at(-1)).toMatch(answer));
      const all = JSON.stringify(await next.call("/spaces"));
      expect(all.split('"name":"Made"')).toHaveLength(times + 1);
    },
  );

  const messages: [string, Point][] = [
    ["before the other agent has it", { when: "before", file: "/log/", text: "over to you", without: "mcp " }],
    ["when the other agent has it", { when: "after", file: "/log/", text: "over to you", without: "mcp " }],
    ["before the sender knows", { when: "before", sends: "tool_answer" }],
    ["when the sender knows", { when: "after", sends: "tool_answer" }],
  ];

  test.each(messages)(
    "a message to another agent, with the server killed %s, arrives once",
    {
      timeout: 60_000,
    },
    async (_, point) => {
      const m = await machine(elsewhere);
      const first = await m.start();
      const [{ id: other }, { id: space }] = [await first.createSpace("Other"), await first.createSpace("Work")];
      for (const id of [other, space]) await first.prompt(id, "hello");
      const [to, from] = [await first.idle(other), await first.idle(space)];
      const message = `mcp message_agent ${JSON.stringify({ spaceId: other, text: "over to you" })}`;
      await first.killedAt(point, () => first.prompt(space, message));
      const next = await m.start();
      await vi.waitFor(() => expect(said(m, to.id).filter((t) => t.includes("over to you"))).toHaveLength(1), 10_000);
      await next.idle(space);
      await next.idle(other);
      expect(said(m, from.id).at(-1)).toMatch(/entryId/);
      const inbox = InboxEntryList.parse(await next.call(`/agents/sessions/${to.id}/inbox`));
      expect(inbox.filter((e) => e.text === "over to you")).toHaveLength(1);
      expect(said(m, to.id).filter((t) => t.includes("over to you"))).toHaveLength(1);
    },
  );
}
