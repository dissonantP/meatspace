import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "../chain/testing/server";

// QA flows for alerts (tasks 146, 147) beyond the builder's: every event's switch, a question
// counts as blocked, and Pushover as the default without its keys sends nothing anywhere.
afterEach(stopServers);

const device = { endpoint: "https://push.example/qa", keys: { p256dh: "BKey", auth: "secret" } };

async function serverWithPush() {
  const s = makeServer();
  expect((await s.call("/notifications/push/devices", { method: "PUT", body: device })).status).toBe(204);
  return s;
}
const switches = (s: ReturnType<typeof makeServer>, events: Record<string, boolean>) =>
  s.call("/notifications", { method: "PATCH", body: { events } });

test("with new updates off, finishing a prompt sends nothing; on again, it does", async () => {
  const s = await serverWithPush();
  expect((await switches(s, { updates: false })).status).toBe(200);
  const space = await s.createSpace("Quiet");
  const agent = await s.startSpace(space);
  await s.prompt(agent, "hello");
  await s.idle(agent);
  expect(s.alerts).toEqual([]);
  await switches(s, { updates: true });
  await s.prompt(agent, "hello");
  await until(() => s.alerts.length, "the updates alert");
  expect(s.alerts).toEqual([
    { via: "push", to: device.endpoint, alert: { title: "Quiet", body: "has new updates", url: `/s/${space.id}` } },
  ]);
});

test("with blocked off, a permission request sends nothing", async () => {
  const s = await serverWithPush();
  const space = await s.createSpace("Asker");
  const agent = await s.startSpace(space);
  await switches(s, { blocked: false });
  s.alerts.length = 0;
  await s.prompt(agent, "tool");
  await until(() => s.agents.get(agent)?.waiting, "the permission request");
  expect(s.alerts).toEqual([]);
});

test("a question to the user is blocked too, and its alert carries the question", async () => {
  const s = await serverWithPush();
  const space = await s.createSpace("Chooser");
  const agent = await s.startSpace(space);
  s.alerts.length = 0;
  await s.prompt(agent, "ask");
  await until(() => s.alerts.length, "the blocked alert");
  expect(s.alerts[0]?.alert).toEqual({ title: "Chooser", body: "is blocked: Which database?", url: `/s/${space.id}` });
});

test("Pushover as the default without its keys: alerts go nowhere, nothing throws", async () => {
  const s = await serverWithPush();
  expect((await s.call("/notifications", { method: "PATCH", body: { notifier: "pushover" } })).status).toBe(200);
  const space = await s.createSpace("Nowhere");
  await s.startSpace(space);
  expect(s.alerts).toEqual([]);
  const test = await s.call("/notifications/pushover/test", { method: "POST" });
  expect(test.status).toBe(502);
  expect(await test.json()).toEqual({ error: "Pushover needs both its user key and app token" });
});

test("bad settings changes are refused", async () => {
  const s = makeServer();
  expect((await switches(s, { blocked: "no" as unknown as boolean })).status).toBe(400);
  expect((await switches(s, { sleeping: true })).status).toBe(400);
  expect((await s.call("/notifications/push/devices", { method: "PUT", body: { endpoint: "https://x" } })).status).toBe(
    400,
  );
});
