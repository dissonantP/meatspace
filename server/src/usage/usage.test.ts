import { Usage } from "@meatspace/shared";
import { Hono } from "hono";
import { expect, test } from "vitest";
import { readClaudeUsage } from "./claude-usage";
import { cachedUsage, usageRoutes } from "./routes";

/** A stand-in for the Claude CLI: answers the usage request on its first line with `limits`. */
const fakeCli = (limits: unknown) => [
  process.execPath,
  "-e",
  `process.stdin.once("data", (d) => { const { request_id } = JSON.parse(d); console.log(JSON.stringify({ type: "system" })); console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id, response: { rate_limits: ${JSON.stringify(limits)} } } })); setInterval(() => {}, 1000); });`,
];

test("reads both limits, as percent used and reset time, from the CLI's usage reply", async () => {
  const usage = await readClaudeUsage(
    fakeCli({
      five_hour: { utilization: 42, resets_at: "2026-11-26T22:20:00.379983+00:00" },
      seven_day: { utilization: 7, resets_at: "2026-12-01T09:00:00+00:00" },
    }),
    process.cwd(),
  );
  expect(usage).toEqual({
    fiveHour: { percent: 42, resetsAt: "2026-11-26T22:20:00.379Z" },
    weekly: { percent: 7, resetsAt: "2026-12-01T09:00:00.000Z" },
  });
  expect(Usage.parse(usage)).toEqual(usage);
});

test("a limit that doesn't apply is left out", async () => {
  const usage = await readClaudeUsage(
    fakeCli({ five_hour: null, seven_day: { utilization: 3, resets_at: null } }),
    process.cwd(),
  );
  expect(usage).toEqual({ weekly: { percent: 3 } });
  expect(await readClaudeUsage(fakeCli(null), process.cwd())).toEqual({});
});

test("a CLI that can't run or never answers is an error", async () => {
  await expect(readClaudeUsage(["no-such-claude-cli"], process.cwd())).rejects.toThrow(/can't run/);
  await expect(
    readClaudeUsage([process.execPath, "-e", "setInterval(() => {}, 1000)"], process.cwd(), 300),
  ).rejects.toThrow(/no usage/);
});

test("the route reads once per interval and tries again after a failure", async () => {
  let reads = 0;
  let fail = true;
  const app = new Hono().route(
    "/",
    usageRoutes(
      cachedUsage(async () => {
        reads++;
        if (fail) throw new Error("not logged in");
        return { weekly: { percent: 1 } };
      }),
    ),
  );
  const res = await app.request("/");
  expect(res.status).toBe(502);
  expect(await res.json()).toEqual({ error: "not logged in" });
  fail = false;
  expect(await (await app.request("/")).json()).toEqual({ weekly: { percent: 1 } });
  await app.request("/");
  expect(reads).toBe(2);
});
