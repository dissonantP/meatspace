import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import type { AgentStarters } from "../client/agents";
import { saveClientConfig } from "../client/config";
import { run } from "../client/run";
import { MachineAgent } from "./machine-agent";
import { Machines } from "./machines";
import { fakeBox } from "./testing/box";

// An agent process on another machine, with the wire between them cut (rather than either side closing it).

vi.setConfig({ testTimeout: 60_000 });
const waitFor = <T>(check: () => T) => vi.waitFor(check, { timeout: 15_000, interval: 20 });
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "machine-agent-")));
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A machine whose agent is the node script `script`. */
async function setup(script: string, prepare?: (params: Record<string, unknown>) => Record<string, unknown>) {
  const machines = new Machines(temp());
  const box = fakeBox();
  const cut = async () => {
    box.cut();
    await waitFor(() => expect(machines.connected("box")).toBe(false));
  };
  const { dir } = box;
  const file = join(temp(), "agent.mjs");
  writeFileSync(file, script);
  saveClientConfig(dir, { folders: [dir], terminals: false });
  const starters = (): AgentStarters => ({
    claude: {
      command: () => ({ command: process.execPath, args: [file] }),
      rules: {
        session: z.looseObject({ cwd: z.string() }),
        folders: () => [dir],
        loosestMode: () => "auto",
        ...(prepare && { prepare }),
      },
    },
  });
  const stop = new AbortController();
  const running = run(dir, { log: () => undefined, signal: stop.signal, starters });
  cleanups.push(async () => {
    stop.abort();
    await running;
  });
  machines.set("box", box.prefix);
  cleanups.push(() => machines.close());
  const up = () => waitFor(() => expect(machines.connected("box")).toBe(true));
  await up();
  const start = () => {
    const agent = new MachineAgent(machines, "box", "claude");
    cleanups.push(() => agent.stop());
    const ended = new Promise<unknown>((resolve) => {
      agent.once("error", resolve);
      agent.once("exit", (code, signal) => resolve(signal ?? code));
    });
    return { agent, ended };
  };
  return { start, cut, up, dir };
}

const note = (n: number) => `${JSON.stringify({ jsonrpc: "2.0", method: "$/cancel_request", params: { n } })}\n`;

test("the wire cut again and again under heavy output and input: all of it comes, once and in order", async () => {
  const lines = 400_000;
  const { start, cut, up } = await setup(`
    import { createInterface } from "node:readline";
    const seen = [];
    createInterface({ input: process.stdin }).on("line", (l) => seen.push(JSON.parse(l).params.n));
    for (let i = 0; i < ${lines}; i++)
      if (!process.stdout.write(i + " ".repeat(100) + "\\n")) await new Promise((r) => process.stdout.once("drain", r));
    while (seen.at(-1) !== -1) await new Promise((r) => setTimeout(r, 20));
    process.stdout.write(JSON.stringify(seen) + "\\n", () => process.exit(0));
  `);
  const { agent, ended } = start();
  let next = 0;
  let wrong = 0;
  let last = "";
  let rest = "";
  agent.stdout.setEncoding("utf8").on("data", (text: string) => {
    const all = (rest + text).split("\n");
    rest = all.pop() ?? "";
    for (const line of all) {
      if (next < lines && Number.parseInt(line, 10) !== next++) wrong++;
      last = line;
    }
  });
  let sent = 0;
  for (let i = 1; i <= 3; i++) {
    await waitFor(() => expect(next).toBeGreaterThan(i * 20_000));
    const gone = cut();
    for (let k = 0; k < 5; k++) agent.stdin.write(note(sent++));
    await gone;
    for (let k = 0; k < 5; k++) agent.stdin.write(note(sent++));
    await up();
  }
  agent.stdin.write(note(-1));
  expect(await ended).toBe(0);
  expect({ next, wrong }).toEqual({ next: lines, wrong: 0 });
  await waitFor(() => expect(last.startsWith("[")).toBe(true));
  expect(JSON.parse(last)).toEqual([...Array(sent).keys(), -1]);
});

test("input written while what was said isn't being read, and the wire is cut, waits for the next connection", async () => {
  const { start, cut, up } = await setup(`
    process.stdin.pipe(process.stdout);
    process.stdout.write("x".repeat(3_000_000) + "\\n");
  `);
  const { agent } = start();
  await agent.settled();
  await new Promise((r) => setTimeout(r, 300));
  await cut();
  for (let i = 0; i < 5; i++) agent.stdin.write(note(i));
  await up();
  let all = "";
  agent.stdout.on("data", (chunk) => {
    all += chunk;
  });
  await waitFor(() => expect(all.match(/"n":\d/g)).toEqual([0, 1, 2, 3, 4].map((n) => `"n":${n}`)));
});

test("a new agent of the same kind ends one the server has lost, and stopping one while it's away ends it there", async () => {
  const pids = join(temp(), "pids");
  const { start, cut, up } = await setup(`
    import { appendFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
    process.stdin.resume();
  `);
  const alive = () =>
    readFileSync(pids, "utf8")
      .trim()
      .split("\n")
      .map((pid) => {
        try {
          return process.kill(Number(pid), 0);
        } catch {
          return false;
        }
      });
  const first = start();
  await first.agent.settled();
  await waitFor(() => expect(alive()).toEqual([true]));
  await cut();
  first.agent.stop();
  await up();
  await start().agent.settled();
  await waitFor(() => expect(alive()).toEqual([false, true]));
});

test("a session that can't be set up there is said so, and the agent goes on", async () => {
  let broken = true;
  const prepare = (params: Record<string, unknown>) => {
    if (broken) throw new Error("the disk is full");
    return params;
  };
  const { start, dir } = await setup("process.stdin.pipe(process.stdout);", prepare);
  const { agent } = start();
  let all = "";
  agent.stdout.on("data", (chunk) => {
    all += chunk;
  });
  const ask = (id: number) =>
    agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "session/new", params: { cwd: dir } })}\n`);
  ask(1);
  await waitFor(() =>
    expect(JSON.parse(all)).toMatchObject({ id: 1, error: { message: expect.stringContaining("disk is full") } }),
  );
  broken = false;
  all = "";
  ask(2);
  await waitFor(() => expect(JSON.parse(all)).toMatchObject({ id: 2, method: "session/new" }));
});
