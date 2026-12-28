import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { expect, onTestFinished, test } from "vitest";
import { ActivityLog } from "./log";
import { activityRoutes } from "./routes";

test("an agent isn't given what a command said on a machine that isn't heard", async () => {
  const dir = mkdtempSync(join(tmpdir(), "task-output-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const log = new ActivityLog(dir);
  log.record("task-1", { type: "task_run_ended", outcome: "failed", fromHost: "far", output: "said", error: "why" });
  const routes = activityRoutes(log, undefined, undefined, (host) => host !== "far");
  const app = new Hono<{ Variables: { agentSession?: string } }>()
    .use(async (c, next) => {
      c.set("agentSession", c.req.header("x-agent"));
      await next();
    })
    .route("/", routes);
  const read = async (headers: Record<string, string>) =>
    ((await (await app.request("/sessions/task-1", { headers })).json()) as { events: object[] }).events[0];
  expect(await read({})).toMatchObject({ output: "said", error: "why" });
  const toAgent = await read({ "x-agent": "a" });
  expect(toAgent).toMatchObject({ error: "no details" });
  expect(toAgent).not.toHaveProperty("output");
});
