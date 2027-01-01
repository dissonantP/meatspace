import { NotificationSettings, PushDevice, PushKey, pushDeviceId } from "@meatspace/shared";
import { afterEach, expect, test } from "vitest";
import { makeServer, stopServers, until } from "../chain/testing/server";

// QA flows for push notifications, alerts and Pushover (tasks 145, 146, 147), through the HTTP API
// with the fake ACP agent and fake senders.

afterEach(stopServers);

type Server = ReturnType<typeof makeServer>;
const device = (name: string) => ({
  endpoint: `https://push.example/${name}`,
  keys: { p256dh: "BKey", auth: "secret" },
});
const settings = async (s: Server) => NotificationSettings.parse(await (await s.call("/notifications")).json());
const change = (s: Server, body: unknown) =>
  s.call("/notifications", { method: "PATCH", body, headers: { origin: "https://meatspace.example" } });
const pushOn = async (s: Server, name: string, headers?: Record<string, string>) =>
  expect((await s.call("/notifications/push/devices", { method: "PUT", body: device(name), headers })).status).toBe(
    204,
  );
const devices = async (s: Server) =>
  PushDevice.array().parse(await (await s.call("/notifications/push/devices")).json());
const pushOff = async (s: Server, name: string) =>
  s.call(`/notifications/push/devices/${await pushDeviceId(device(name).endpoint)}`, { method: "DELETE" });

test("a chat with notifications on tells of every reply, with its start, whatever the switches say", async () => {
  const s = makeServer();
  await pushOn(s, "phone");
  const space = await s.createSpace("Alpha");
  const agent = await s.startSpace(space);
  await change(s, { events: { updates: false, blocked: false } });
  s.alerts.length = 0;
  await s.ask(agent, "unheard");
  expect(s.alerts).toEqual([]);

  expect((await change(s, { chat: { key: space.id, on: true } })).status).toBe(200);
  await s.ask(agent, "hello");
  await until(() => s.alerts.length, "the reply");
  const [sent] = s.alerts.map((a) => a.alert);
  expect(sent).toMatchObject({ title: "Alpha", url: `/s/${space.id}` });
  expect(sent?.body).toContain("hello");

  s.alerts.length = 0;
  await change(s, { chat: { key: space.id, on: false } });
  await s.ask(agent, "quiet again");
  expect(s.alerts).toEqual([]);
});

test("push on a device: a test reaches only it; turned off, it gets nothing", async () => {
  const s = makeServer();
  const key = PushKey.parse(await (await s.call("/notifications/push/key")).json());
  expect(key.publicKey).toMatch(/^[\w-]{80,}$/);
  // The same key every time: devices subscribed with it.
  expect(await (await s.call("/notifications/push/key")).json()).toEqual(key);
  await pushOn(s, "phone");
  await pushOn(s, "laptop");
  const test = await s.call("/notifications/push/test", {
    method: "POST",
    body: { endpoint: device("phone").endpoint },
  });
  expect(test.status).toBe(204);
  expect(s.alerts).toEqual([
    { via: "push", to: device("phone").endpoint, alert: { title: "Meatspace", body: "Test alert", url: "/" } },
  ]);
  expect((await pushOff(s, "phone")).status).toBe(204);
  const off = await s.call("/notifications/push/test", {
    method: "POST",
    body: { endpoint: device("phone").endpoint },
  });
  expect(off.status).toBe(409);
});

test("the devices with push on are listed by name, and removing a lost one stops its alerts", async () => {
  const s = makeServer();
  const android =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
  await pushOn(s, "phone", { "user-agent": android });
  await pushOn(s, "laptop", { "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0" });
  const listed = await devices(s);
  expect(listed.map(({ id, name }) => ({ id, name }))).toEqual([
    { id: await pushDeviceId(device("phone").endpoint), name: "Chrome on Android" },
    { id: await pushDeviceId(device("laptop").endpoint), name: "Firefox on Linux" },
  ]);
  // Never the subscription itself: whoever has it can push to that device.
  expect(JSON.stringify(listed)).not.toContain("push.example");
  // Renewed, it keeps when it was added.
  await pushOn(s, "phone", { "user-agent": android });
  expect((await devices(s)).find((d) => d.name === "Chrome on Android")?.added).toBe(listed[0]?.added);
  expect((await pushOff(s, "phone")).status).toBe(204);
  expect((await devices(s)).map((d) => d.name)).toEqual(["Firefox on Linux"]);
  expect((await settings(s)).pushDevices).toBe(1);
  const space = await s.createSpace("After");
  await s.startSpace(space);
  expect(s.alerts.map((a) => a.to)).toEqual([device("laptop").endpoint]);
});

test("a space that's blocked, crashes or has new updates alerts every device, each event behind its switch", async () => {
  const s = makeServer();
  await pushOn(s, "phone");
  const space = await s.createSpace("Builder");
  const agent = await s.startSpace(space);
  const url = `/s/${space.id}`;
  // Starting it was a turn of yours: new updates.
  expect(s.alerts).toEqual([
    { via: "push", to: device("phone").endpoint, alert: { title: "Builder", body: "has new updates", url } },
  ]);
  s.alerts.length = 0;

  await s.prompt(agent, "tool");
  await until(() => s.alerts.length, "the blocked alert");
  expect(s.alerts[0]?.alert).toEqual({ title: "Builder", body: expect.stringMatching(/^is blocked: /), url });
  await s.call(`/agents/sessions/${agent}/cancel`, { method: "POST" });
  await s.idle(agent);
  s.alerts.length = 0;

  expect((await change(s, { events: { crashed: false } })).status).toBe(200);
  expect((await settings(s)).events).toEqual({ blocked: true, crashed: false, updates: true });
  await s.prompt(agent, "crash");
  await until(() => s.agents.get(agent)?.state === "dead", "the crash");
  expect(s.alerts.filter((a) => a.alert.body === "crashed")).toEqual([]);

  await change(s, { events: { crashed: true } });
  await s.call(`/spaces/${space.id}/agent/restart`, { method: "POST" });
  await until(() => s.agents.get(agent)?.state === "idle", "the restart");
  await s.prompt(agent, "crash");
  await until(() => s.alerts.find((a) => a.alert.body === "crashed"), "the crashed alert");
});

test("Pushover keys are never returned; set as the default notifier, alerts go there with a link to the space", async () => {
  const s = makeServer();
  await pushOn(s, "phone");
  expect((await settings(s)).pushover).toEqual({ userKey: false, appToken: false });
  const tested = await s.call("/notifications/pushover/test", { method: "POST" });
  expect(tested.status).toBe(502);

  const res = await change(s, { pushover: { userKey: "u-secret", appToken: "t-secret" }, notifier: "pushover" });
  const body = await res.text();
  expect(body).not.toContain("secret");
  expect(NotificationSettings.parse(JSON.parse(body))).toMatchObject({
    notifier: "pushover",
    pushover: { userKey: true, appToken: true },
  });
  expect(await (await s.call("/notifications")).text()).not.toContain("secret");
  expect((await s.call("/notifications/pushover/test", { method: "POST" })).status).toBe(204);
  expect(s.alerts.pop()).toMatchObject({ via: "pushover", to: "u-secret", alert: { body: "Test alert" } });

  const space = await s.createSpace("Docs");
  await s.startSpace(space);
  expect(s.alerts).toEqual([
    {
      via: "pushover",
      to: "u-secret",
      alert: { title: "Docs", body: "has new updates", url: `https://meatspace.example/s/${space.id}` },
    },
  ]);

  // A bad key says why; clearing one turns Pushover's test off.
  await change(s, { pushover: { appToken: "bad" } });
  const refused = await s.call("/notifications/pushover/test", { method: "POST" });
  expect(await refused.json()).toEqual({ error: "application token is invalid" });
  await change(s, { pushover: { userKey: "" } });
  expect((await settings(s)).pushover).toEqual({ userKey: false, appToken: true });
});

test("only spaces the user allows can send their own notification, with a link", async () => {
  const s = makeServer();
  await pushOn(s, "phone");
  const hub = await s.createSpace("Hub");
  const other = await s.createSpace("Other");
  await s.startSpace(hub);
  await s.startSpace(other);
  const send = (space: { id: string }, body: unknown) =>
    s.call("/notifications/send", {
      method: "POST",
      body,
      headers: { authorization: `Bearer ${s.agentTokens.of(s.spaceAgents.mustOf(space.id).id)}` },
    });
  const note = { title: "Hub", body: "Digest ready", url: "/s/x" };
  expect((await send(hub, note)).status).toBe(403);

  // An agent can't allow itself; the user can.
  const self = await s.call("/notifications", {
    method: "PATCH",
    body: { senders: [hub.id] },
    headers: { authorization: `Bearer ${s.agentTokens.of(s.spaceAgents.mustOf(hub.id).id)}` },
  });
  expect(self.status).toBe(403);
  expect((await change(s, { senders: [hub.id] })).status).toBe(200);
  expect((await settings(s)).senders).toEqual([hub.id]);

  s.alerts.length = 0;
  expect((await send(hub, note)).status).toBe(204);
  expect(s.alerts).toMatchObject([{ alert: note }]);
  expect((await send(other, note)).status).toBe(403);
  expect((await send(hub, { title: "Hub" })).status).toBe(400);

  // Global options override the list; an agent can't set them either.
  expect(
    (
      await s.call("/notifications", {
        method: "PATCH",
        body: { sendMode: "all" },
        headers: { authorization: `Bearer ${s.agentTokens.of(s.spaceAgents.mustOf(hub.id).id)}` },
      })
    ).status,
  ).toBe(403);
  await change(s, { sendMode: "all" });
  expect((await send(other, note)).status).toBe(204);
  await change(s, { sendMode: "none" });
  expect((await send(hub, note)).status).toBe(403);
});

test("a test that doesn't go says why; a device the push service dropped is turned off", async () => {
  const s = makeServer();
  const test = (name: string) =>
    s.call("/notifications/push/test", { method: "POST", body: { endpoint: device(name).endpoint } });
  await pushOn(s, "refused");
  const refused = await test("refused");
  expect(refused.status).toBe(502);
  expect(await refused.json()).toEqual({ error: "the push service refused it: bad VAPID key" });
  await pushOn(s, "gone");
  const gone = await test("gone");
  expect(gone.status).toBe(409);
  expect(await gone.json()).toEqual({ error: "the push service dropped this device: turn push on again" });
  expect(await (await test("gone")).json()).toEqual({ error: "push is off on this device" });
  // An alert still reaches the devices that work.
  await pushOn(s, "phone");
  const space = await s.createSpace("Fanout");
  await s.startSpace(space);
  expect(s.alerts.map((a) => a.to)).toEqual([device("phone").endpoint]);
});

test("bad requests are refused", async () => {
  const s = makeServer();
  const http = { ...device("x"), endpoint: "http://push.example/x" };
  expect((await s.call("/notifications/push/devices", { method: "PUT", body: http })).status).toBe(400);
  expect((await change(s, { notifier: "email" })).status).toBe(400);
});

test("no alert about a space someone is watching, on any notifier; once they stop, alerts come again", async () => {
  const s = makeServer();
  await pushOn(s, "phone");
  await change(s, { pushover: { userKey: "u-secret", appToken: "t-secret" } });
  const space = await s.createSpace("Watched");
  const agent = await s.startSpace(space);
  const turn = async () => {
    s.alerts.length = 0;
    await s.ask(agent, "hello");
  };
  for (const notifier of ["device", "pushover"]) {
    await change(s, { notifier });
    const stream = await s.call(`/notifications/watching/${space.id}`);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    await turn();
    expect(s.alerts).toEqual([]);
    // Closing the App (or looking away) closes the stream.
    await stream.body?.cancel();
    await turn();
    await until(() => s.alerts.length, "the updates alert");
    expect(s.alerts[0]).toMatchObject({ via: notifier === "device" ? "push" : "pushover" });
  }
  // Ended for everyone by a logout.
  await s.call(`/notifications/watching/${space.id}`);
  s.notifications.watching.endAll();
  await turn();
  await until(() => s.alerts.length, "the alert after the watch ended");
});

test("only the App itself can watch a space", async () => {
  const s = makeServer();
  const space = await s.createSpace("Muted");
  const res = await s.call(`/notifications/watching/${space.id}`, { headers: { "sec-fetch-site": "same-site" } });
  expect(res.status).toBe(403);
  expect(s.notifications.watching.has(space.id)).toBe(false);
});
