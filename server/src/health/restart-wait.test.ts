import { Hono } from "hono";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ChainError } from "../chain/chain";
import { scriptRoutes } from "../spaces/script-routes";
import { lifecycle } from "./lifecycle";
import { type Keeps, RestartWait, type Work } from "./restart-wait";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  lifecycle.waiting = undefined;
  vi.useRealTimers();
});

function makeWait(working: Work[]) {
  const release = vi.fn();
  const changed = vi.fn();
  const hold = vi.fn((_waitsFor: (spaceId: string) => boolean) => ({ changed, release }));
  const asked = vi.fn((_keeps: Keeps) => working);
  return { wait: new RestartWait({ working: asked, hold }), asked, hold, changed, release, working };
}
const inMinutes = (m: number) => Date.now() + m * 60_000;

test("a restart waits for what works, but not for the space that asked, holding new work back once", () => {
  const { wait, hold, working } = makeWait([
    { spaceId: "a", name: "A", doing: "a turn" },
    { spaceId: "b", name: "B", doing: "background work" },
  ]);
  const ask = { from: "a", until: inMinutes(30) };
  expect(wait.ask(ask)).toEqual({ ready: false, working: [{ spaceId: "b", name: "B", doing: "background work" }] });
  expect(lifecycle.waiting).toEqual({ until: ask.until, working: [{ spaceId: "b", name: "B" }] });
  working.pop();
  expect(wait.ask(ask)).toEqual({ ready: true, working: [] });
  expect(hold).toHaveBeenCalledTimes(1);
});

test("which agents go on is asked of this machine and of the others, and an older script's word is for both", () => {
  const { wait, asked } = makeWait([]);
  const until = inMinutes(30);
  wait.ask({ until, keepsAgents: false, keepsElsewhere: true });
  wait.ask({ until, keepsAgents: true });
  wait.ask({ until });
  expect(asked.mock.calls).toEqual([
    [{ here: false, elsewhere: true }],
    [{ here: true, elsewhere: true }],
    [{ here: false, elsewhere: false }],
  ]);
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
  expect(lifecycle.waiting).toBeUndefined();

  wait.ask({ until: inMinutes(30) });
  vi.advanceTimersByTime(9 * 60_000);
  wait.ask({ until: inMinutes(30) });
  vi.advanceTimersByTime(9 * 60_000);
  expect(release).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60_000);
  expect(release).toHaveBeenCalledTimes(2);
  expect(lifecycle.waiting).toBeUndefined();
});

test("new work is held for the wait's first and last five minutes only, and once the restart may go ahead", () => {
  const working: Work[] = [{ name: "B", doing: "a turn" }];
  const { wait } = makeWait(working);
  const until = inMinutes(30);
  const after = (minutes: number) => {
    vi.advanceTimersByTime(minutes * 60_000);
    wait.ask({ until });
    return wait.holding;
  };
  expect(after(0)).toBe(true);
  expect(after(4)).toBe(true);
  expect(after(1)).toBe(false);
  expect(after(9)).toBe(false);
  expect(after(9)).toBe(false);
  expect(after(3)).toBe(true);
  wait.end();
  expect(wait.holding).toBe(false);

  const later = inMinutes(60);
  wait.ask({ until: later });
  vi.advanceTimersByTime(8 * 60_000);
  wait.ask({ until: later });
  expect(wait.holding).toBe(false);
  working.pop();
  expect(wait.ask({ until: later }).ready).toBe(true);
  expect(wait.holding).toBe(true);
  expect(lifecycle.waiting).toEqual({ until: later, working: [] });
});

test("messages go to the spaces it waits for only: not the one that asked, nor any once it may go ahead", () => {
  const working = [
    { spaceId: "a", name: "A", doing: "background work" },
    { spaceId: "b", name: "B", doing: "background work" },
  ];
  const { wait, hold, changed } = makeWait(working);
  const ask = { from: "a", until: inMinutes(30) };
  wait.ask(ask);
  const waitsFor = hold.mock.calls[0]?.[0] as (spaceId: string) => boolean;
  expect([waitsFor("a"), waitsFor("b")]).toEqual([false, true]);
  wait.ask(ask);
  expect(changed).not.toHaveBeenCalled();
  working.pop();
  wait.ask(ask);
  expect(waitsFor("b")).toBe(false);
  // One that starts during the build is waited for again.
  working.push({ spaceId: "c", name: "C", doing: "background work" });
  wait.ask(ask);
  expect(waitsFor("c")).toBe(true);
  expect(changed).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(30 * 60_000);
  wait.ask(ask);
  expect(waitsFor("c")).toBe(false);
});

test("the open apps hear of a space once, whatever it does", () => {
  const { wait } = makeWait([
    { spaceId: "a", name: "A", doing: "a turn" },
    { spaceId: "a", name: "A", doing: "a scheduled command" },
    { name: "turns", doing: "resuming" },
  ]);
  wait.ask({ until: inMinutes(30) });
  expect(lifecycle.waiting?.working).toEqual([{ spaceId: "a", name: "A" }, { name: "turns" }]);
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
  expect(lifecycle.waiting).toBeUndefined();
  const asked = await call("POST", "right", wait);
  expect(await asked.json()).toEqual({ ready: true, working: [] });
  expect((await call("DELETE", "wrong", wait)).status).toBe(401);
  expect(release).not.toHaveBeenCalled();
  expect((await call("DELETE", "right", wait)).status).toBe(204);
  expect(release).toHaveBeenCalledTimes(1);
  expect((await call("POST", "right")).status).toBe(404);
});

test("a script's message to a space that takes none now is refused, not a server error", async () => {
  const token = { matches: () => true } as never;
  const spaceAgents = {
    messageFromScript: async () => {
      throw new ChainError("It's handed over");
    },
  };
  const res = await new Hono().route("/api", scriptRoutes(token, spaceAgents as never)).request("/api/script/inbox", {
    method: "POST",
    headers: { authorization: "Bearer any", "content-type": "application/json" },
    body: JSON.stringify({ spaceId: "a", sender: "Dagu", text: "x" }),
  });
  expect([res.status, await res.json()]).toEqual([409, { error: "It's handed over" }]);
});
