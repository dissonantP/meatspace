import { Hono } from "hono";
import { expect, test } from "vitest";
import { systemRoutes } from "./routes";

test("another machine's load is the user's alone", async () => {
  const load = { cpu: 1, cores: 1, memory: { used: 1, total: 2 } };
  const routes = systemRoutes(async () => load);
  const agent = new Hono<{ Variables: { agentSession: string } }>()
    .use(async (c, next) => {
      c.set("agentSession", "s1");
      await next();
    })
    .route("/", routes);
  expect((await agent.request("/?host=box")).status).toBe(403);
  expect((await agent.request("/?host=box&programs")).status).toBe(403);
  expect((await agent.request("/")).status).toBe(200);
  expect((await agent.request("/?host=local")).status).toBe(200);
  expect((await routes.request("/?host=box")).status).toBe(200);
});
