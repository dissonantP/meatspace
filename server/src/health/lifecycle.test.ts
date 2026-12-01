import { Hono } from "hono";
import { expect, test } from "vitest";
import { scriptRoutes } from "../spaces/script-routes";
import { lifecycle } from "./lifecycle";
import { healthRoutes } from "./routes";

const token = { matches: (given: string) => given === "right" };
const app = new Hono().route("/api", scriptRoutes(token as never, {} as never)).route("/health", healthRoutes);
const announce = (bearer: string) =>
  app.request("/api/script/restarting", { method: "POST", headers: { authorization: `Bearer ${bearer}` } });

test("a deploy's announcement shows in the health reading, with the same boot id", async () => {
  const before = await (await app.request("/health")).json();
  expect(before).toEqual({ status: "ok", bootId: lifecycle.bootId });
  expect((await announce("wrong")).status).toBe(401);
  expect(await (await app.request("/health")).json()).not.toHaveProperty("restarting");
  expect((await announce("right")).status).toBe(204);
  expect(await (await app.request("/health")).json()).toEqual({
    status: "ok",
    bootId: lifecycle.bootId,
    restarting: true,
  });
  lifecycle.restarting = false;
});
