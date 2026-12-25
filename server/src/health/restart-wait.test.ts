import { Hono } from "hono";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { scriptRoutes } from "../spaces/script-routes";
import { lifecycle } from "./lifecycle";
import { RestartWait, type Work } from "./restart-wait";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  lifecycle.waiting = false;
  vi.useRealTimers();
});

function makeWait(working: Work[]) {
  const release = vi.fn();
  const hold = vi.fn(() => release);
  return { wait: new RestartWait({ working: () => working, hold }), hold, release, working };
}
const inMinutes = (m: number) => Date.now() + m * 60_000;

test("a restart waits for what works, but not for the space that asked, holding new work back once", () => {
  const { wait, hold, working } = makeWait([
    { spaceId: "a", name: "A", doing: "a turn" },
    { spaceId: "b", name: "B", doing: "background work" },
  ]);
  const ask = { from: "a", until: inMinutes(30) };
  expect(wait.ask(ask)).toEqual({ ready: false, working: [{ spaceId: "b", name: "B", doing: "background work" }] });
  expect(lifecycle.waiting).toBe(true);
  working.pop();
  expect(wait.ask(ask)).toEqual({ ready: true, working: [] });
  expect(hold).toHaveBeenCalledTimes(1);
});

test("at its time limit the restart goes ahead whatever works, which it still names", () => {
  const { wait } = makeWait([{ name: "B", doing: "a turn" }]);
  const until = inMinutes(30);
  vi.advanceTimersByTime(30 * 60_000 - 1);
  expect(wait.ask({ until }).ready).toBe(false);
  vi.advanceTimersByTime(1);
  expect(wait.ask({ until })).toMatchObject({ ready: true, working: [{ name: "B" }] });
});

test("what's held back goes on when the script calls the restart off, or isn't heard from for ten minutes", () => {
  const { wait, release } = makeWait([]);
  wait.ask({ until: inMinutes(30) });
  wait.end();
  expect(release).toHaveBeenCalledTimes(1);
  expect(lifecycle.waiting).toBe(false);

  wait.ask({ until: inMinutes(30) });
  vi.advanceTimersByTime(9 * 60_000);
  wait.ask({ until: inMinutes(30) });
  vi.advanceTimersByTime(9 * 60_000);
  expect(release).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60_000);
  expect(release).toHaveBeenCalledTimes(2);
  expect(lifecycle.waiting).toBe(false);
});

test("a script asks and calls off with its token, and only where there's a wait to ask (the script socket)", async () => {
  const { wait, release } = makeWait([]);
  const token = { matches: (given: string) => given === "right" } as never;
  const call = (method: string, bearer: string, restartWait?: RestartWait) =>
    new Hono().route("/api", scriptRoutes(token, {} as never, restartWait)).request("/api/script/restart-wait", {
      method,
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      ...(method === "POST" && { body: JSON.stringify({ until: inMinutes(30) }) }),
    });
  expect((await call("POST", "wrong", wait)).status).toBe(401);
  expect(lifecycle.waiting).toBe(false);
  const asked = await call("POST", "right", wait);
  expect(await asked.json()).toEqual({ ready: true, working: [] });
  expect((await call("DELETE", "wrong", wait)).status).toBe(401);
  expect(release).not.toHaveBeenCalled();
  expect((await call("DELETE", "right", wait)).status).toBe(204);
  expect(release).toHaveBeenCalledTimes(1);
  expect((await call("POST", "right")).status).toBe(404);
});
