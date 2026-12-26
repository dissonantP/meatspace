import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DailyGoals, Todo } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, tmp } from "../chain/testing/server";

afterEach(stopServers);

const at = { pos: 0, at: "2026-12-23T00:00:00.000Z" };
/** A server with one past day written. */
function withDay() {
  const dirs = { config: tmp(), transcripts: tmp(), projects: tmp() };
  const day = { from: at, until: at, you: "You planned the garden.", agents: "Built the beds." };
  writeFileSync(
    join(dirs.config, "daily.json"),
    JSON.stringify({ since: at.at, todos: [], days: { "2026-12-23": day } }),
  );
  const s = makeServer(dirs);
  writeFileSync(
    join(dirs.config, "daily", "2026-12-23.json"),
    JSON.stringify([{ at: at.at, space: "Home / Garden", answering: "Pots?", text: "yes" }]),
  );
  return s;
}

test("the page's routes: todos, a past day's entry and when the day ends", async () => {
  const s = withDay();
  const page = async () => DailyGoals.parse(await (await s.call("/daily")).json());
  const { today, days } = await page();
  expect(days).toEqual(["2026-12-23"]);

  const added = await s.call("/daily/todos", { method: "POST", body: { text: " Water the plants ", day: today } });
  expect(added.status).toBe(201);
  const { id } = Todo.parse(await added.json());
  const change = (body: unknown) => s.call(`/daily/todos/${id}`, { method: "PATCH", body });
  expect((await change({ done: true })).status).toBe(204);
  expect((await change({ text: "" })).status).toBe(400);
  expect((await page()).todos).toEqual([{ id, text: "Water the plants", day: today, done: today }]);
  expect((await s.call(`/daily/todos/${id}`, { method: "DELETE" })).status).toBe(204);
  expect((await change({ done: false })).status).toBe(404);

  const past = "/daily/days/2026-12-23";
  expect((await s.call(past, { method: "PATCH", body: { you: "You planned two gardens." } })).status).toBe(204);
  expect(await (await s.call(past)).json()).toEqual({ you: "You planned two gardens.", agents: "Built the beds." });
  expect((await s.call(`/daily/days/${today}`, { method: "PATCH", body: { you: "x" } })).status).toBe(400);
  expect((await s.call("/daily/days/..%2Fsettings")).status).toBe(400);

  expect(await (await s.call("/daily/day-end")).json()).toEqual({ hour: 0 });
  expect((await s.call("/daily/day-end", { method: "PUT", body: { hour: 4 } })).status).toBe(200);
  expect(await (await s.call("/daily/day-end")).json()).toEqual({ hour: 4 });
  expect((await s.call("/daily/day-end", { method: "PUT", body: { hour: 24 } })).status).toBe(400);
});

test("an agent looks days up with its tool, and can change nothing, through the App's API either", async () => {
  const s = withDay();
  const agent = await s.startSpace(await s.createSpace("Work"));
  const look = (args: unknown) => s.result(agent, "daily_goals", args);
  expect(await look({})).toMatchObject({ days: ["2026-12-23"], todos: [] });
  const day = await look({ day: "2026-12-23", messages: true });
  expect(day).toMatchObject({ youDid: "You planned the garden.", agentsDid: "Built the beds." });
  expect(day.messages).toMatchObject([{ answering: "Pots?", text: "yes" }]);
  expect(day.note).toContain("never the user's");
  expect((await look({ search: "beds" })).found).toMatchObject([{ day: "2026-12-23", from: "what agents did" }]);
  expect((await look({ day: "2026-12-22" })).youDid).toBe("(not written yet)");

  const add = { method: "POST", path: "/api/daily/todos", body: { text: "x", day: "2030-01-01" } };
  const refused = await s.tool(agent, "app_api", add);
  expect(JSON.stringify(refused)).toContain("not found");
  expect(
    JSON.stringify(await s.result(agent, "app_api", { path: "/api/routes?path=daily", method: "GET" })),
  ).not.toContain("/api/daily");
  expect(s.daily.page().todos).toEqual([]);
});
