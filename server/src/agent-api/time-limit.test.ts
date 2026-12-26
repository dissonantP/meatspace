import { setTimeout as sleep } from "node:timers/promises";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { withBody } from "../http";
import { askOnPermissionCard, commandsApproved } from "./approval";
import { callApi } from "./call";
import { TOOL_LIMIT_MS, waitingForUser, withTimeLimit } from "./time-limit";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const MINUTE = 60_000;
const after = <T>(ms: number, value: T) => new Promise<T>((r) => setTimeout(() => r(value), ms));
/** How `call` ended, or undefined while it goes on. */
const watch = (call: Promise<unknown>) => {
  const seen: { outcome?: unknown } = {};
  call.then(
    (value) => {
      seen.outcome = value;
    },
    (e: Error) => {
      seen.outcome = e.message;
    },
  );
  return seen;
};

test("a tool that takes minutes is answered; one that's stuck fails after 10", async () => {
  const slow = watch(withTimeLimit(() => after(9 * MINUTE, "done")));
  const stuck = watch(withTimeLimit(() => new Promise(() => undefined)));
  await vi.advanceTimersByTimeAsync(9 * MINUTE);
  expect(slow.outcome).toBe("done");
  expect(stuck.outcome).toBeUndefined();
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(stuck.outcome).toMatch(/gave up on this after 10 minutes.*may still be done/);
  expect(vi.getTimerCount()).toBe(0);
});

test("what fails by itself keeps its own error", async () => {
  await expect(
    withTimeLimit(() => {
      throw new Error("no such space");
    }),
  ).rejects.toThrow("no such space");
  expect(vi.getTimerCount()).toBe(0);
});

test("waiting for the user doesn't count, also for two answers at once; the work before and after does", async () => {
  const call = watch(
    withTimeLimit(async () => {
      await after(6 * MINUTE, undefined);
      await Promise.all([waitingForUser(after(60 * MINUTE, "yes")), waitingForUser(after(90 * MINUTE, "yes"))]);
      await after(5 * MINUTE, undefined);
    }),
  );
  await vi.advanceTimersByTimeAsync(99 * MINUTE);
  expect(call.outcome).toBeUndefined();
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(call.outcome).toMatch(/gave up/);
  await vi.advanceTimersByTimeAsync(60 * MINUTE);
  expect(vi.getTimerCount()).toBe(0);
});

test("through app_api: a card the user answers an hour later still saves the command", async () => {
  vi.useRealTimers();
  const limit = 100;
  const agents = {
    get: () => ({ modes: { currentModeId: "default" } }) as never,
    askUser: () => sleep(limit * 4, true),
  };
  const app = new Hono<{ Variables: { agentSession: string } }>()
    .use(async (c, next) => {
      c.set("agentSession", "a");
      await next();
    })
    .post(
      "/api/save",
      withBody(z.object({ command: z.string() })),
      commandsApproved(askOnPermissionCard(agents), () => ({ title: "Save", commands: ["true"] })),
      (c) => c.json({ saved: true }),
    );
  const request = { method: "POST", path: "/api/save", body: { command: "true" } } as const;
  const call = () => callApi({ fetch: app.fetch, tokenOf: () => "t" }, "a", request);
  expect(await withTimeLimit(call, limit)).toMatchObject({ status: 200, body: { saved: true } });
  expect(limit).toBeLessThan(TOOL_LIMIT_MS);
});
