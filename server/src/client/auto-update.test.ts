import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, expect, test, vi } from "vitest";
import { AgentSessions } from "./agent-sessions";
import { lookForUpdate } from "./auto-update";
import type { ClientConfig } from "./config";
import { RELEASE } from "./release";

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/** A client whose server gives out `release`. */
async function client(release: unknown) {
  let asked = 0;
  const http = createServer((_, res) => {
    asked++;
    res.setHeader("content-type", "application/json").end(JSON.stringify({ release }));
  }).listen(0, "127.0.0.1");
  await once(http, "listening");
  stops.push(() => http.close());
  const config = {
    server: `http://127.0.0.1:${(http.address() as { port: number }).port}`,
    autoUpdate: true,
  } as ClientConfig;
  const state = { idle: true };
  const steps = { installed: true, get: vi.fn(async () => undefined), use: vi.fn(async () => undefined) };
  const look = () => lookForUpdate({ config: () => config, idle: () => state.idle, log: () => undefined, steps });
  const calls = () => [asked, steps.get.mock.calls.length, steps.use.mock.calls.length];
  return { config, state, steps, look, calls };
}

test("a client whose owner turned it on takes another release, when nothing runs there", async () => {
  const c = await client(RELEASE + 1);
  c.config.autoUpdate = false;
  await c.look();
  c.config.autoUpdate = true;
  c.state.idle = false;
  await c.look();
  c.state.idle = true;
  c.steps.installed = false;
  await c.look();
  expect(c.calls()).toEqual([0, 0, 0]);
  c.steps.installed = true;
  await c.look();
  expect(c.calls()).toEqual([1, 1, 1]);
});

test("nothing that started, or was turned off, while it was fetched is ended for it", async () => {
  const c = await client(RELEASE + 1);
  c.steps.get.mockImplementationOnce(async () => {
    c.state.idle = false;
  });
  await c.look();
  c.state.idle = true;
  c.steps.get.mockImplementationOnce(async () => {
    c.config.autoUpdate = false;
  });
  await c.look();
  expect(c.steps.use).not.toHaveBeenCalled();
});

test("the release it is, or an answer that isn't one, changes nothing", async () => {
  const same = await client(RELEASE);
  await same.look();
  expect(same.calls()).toEqual([1, 0, 0]);
  const odd = await client("2; id");
  await expect(odd.look()).rejects.toThrow();
  expect(odd.calls()).toEqual([1, 0, 0]);
});

test("a session is open from its request until it's closed, or couldn't be opened", () => {
  const sessions = new AgentSessions();
  const says = (message: object) => {
    const line = Buffer.from(`${JSON.stringify(message)}\n`);
    for (let i = 0; i < line.length; i += 5) sessions.said(line.subarray(i, i + 5));
  };
  sessions.heard({ id: 1, method: "session/new", params: { cwd: "/" } });
  sessions.heard({ id: 2, method: "session/load", params: { sessionId: "b" } });
  sessions.heard({ id: 3, method: "session/load", params: { sessionId: "c" } });
  expect(sessions.count).toBe(3);
  // A request of the agent's own may have the same id.
  says({ id: 1, method: "session/request_permission", params: { result: "é" } });
  expect(sessions.count).toBe(3);
  says({ id: 1, result: { sessionId: "a" } });
  says({ id: 2, result: {} });
  says({ id: 3, error: { code: 1, message: "no" } });
  expect(sessions.count).toBe(2);
  for (const sessionId of ["a", "b"]) sessions.heard({ id: 4, method: "session/close", params: { sessionId } });
  expect(sessions.count).toBe(0);
});
