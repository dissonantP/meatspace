import { LINK_LEVEL, linkApiRoute, linkedId, type PushAlert } from "@meatspace/shared";
import { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";
import { stopServers, until } from "../chain/testing/server";
import { linkedAlerts } from "../notify/alerts";
import { Watching } from "../notify/watching";
import { LinkAdmin } from "./admin";
import { heardNews } from "./heard";
import { linkedRoutes } from "./routes";
import { newRecord } from "./store";
import { link, type Meatspace, meatspace } from "./testing";

const nothing = async () => ({ items: [] });
vi.setConfig({ testTimeout: 90_000 });
const made: Meatspace[] = [];
afterEach(async () => {
  for (const m of made.splice(0)) m.others.stop();
  await stopServers();
});

const device = {
  endpoint: "https://push.example/phone",
  keys: { p256dh: "p256dh", auth: "auth" },
};

/** `a` dials `b`, which shows it the space Support and not Private; `a` has push on. */
async function linked() {
  const a = await meatspace(made);
  const b = await meatspace(made);
  const support = await b.s.createSpace("Support");
  const builder = await b.s.startSpace(support);
  const hidden = await b.s.createSpace("Private");
  const private_ = await b.s.startSpace(hidden);
  const { onA, onB, state } = link(a, b, "server", "laptop");
  b.links.change(onB, { gives: { ...b.links.must(onB).gives, spaces: [support.id as never] } });
  expect((await a.s.call("/notifications/push/devices", { method: "PUT", body: device })).status).toBe(204);
  const sync = () => a.others.sync(onA);
  await sync();
  const alerts = (): PushAlert[] => a.s.alerts.map((sent) => sent.alert);
  return { a, b, support, builder, hidden, private_, onA, onB, state, sync, alerts };
}

test("nothing alerts until the user turns it on, and then only what happens from there", async () => {
  const { a, b, support, builder, private_, onA, sync, alerts } = await linked();
  expect(a.links.must(onA).notify).toBe(false);
  await b.s.ask(builder, "hello");
  await sync();
  expect(alerts()).toEqual([]);

  a.links.change(onA, { notify: true });
  await sync();
  expect(alerts()).toEqual([]);

  await b.s.ask(builder, "hello again");
  await b.s.ask(private_, "not shown");
  await sync();
  await sync();
  const url = `/linked/${onA}/${support.id}`;
  expect(alerts()).toEqual([{ title: "server: Support", body: "has new updates", url }]);
  a.s.alerts.length = 0;

  // Blocked: what's asked stays there.
  await b.s.prompt(builder, "tool");
  await until(() => b.links.happenedIn(support.id).blocked, "asked");
  await sync();
  await sync();
  expect(alerts()).toEqual([{ title: "server: Support", body: "is blocked", url }]);
  await b.s.call(`/agents/sessions/${builder}/cancel`, { method: "POST" });
  await b.s.idle(builder);
  a.s.alerts.length = 0;

  a.links.change(onA, { notify: false });
  await b.s.ask(builder, "off again");
  await sync();
  a.links.change(onA, { notify: true });
  await sync();
  expect(alerts()).toEqual([]);
});

test.each(["chat-only", "full"] as const)(
  "at %s, the reply to what this one's user sent alerts once",
  async (level) => {
    const { a, b, support, onA, onB, sync, alerts } = await linked();
    b.links.change(onB, { gives: { ...b.links.must(onB).gives, level } });
    a.links.change(onA, { notify: true });
    await sync();
    await a.others.send(onA, { space: support.id }, "a question", { kind: "user" });
    await until(async () => {
      await sync();
      return a.links.must(onA).sent[0]?.state === "answered";
    }, "the reply");
    await sync();
    const url = `/linked/${onA}/${support.id}`;
    expect(alerts()).toEqual([{ title: "server: Support", body: "has new updates", url }]);
  },
);

test("a reply already there when this side hears its message got there still alerts", async () => {
  const { a, b, support, builder, onA, sync, alerts } = await linked();
  a.links.change(onA, { notify: true });
  await sync();
  await a.others.send(onA, { space: support.id }, "a question", { kind: "user" });
  await until(() => b.links.repliedAt[support.id], "the reply");
  await b.s.idle(builder);
  // As if the answer to sending it was lost: it goes again.
  const [sent] = a.links.must(onA).sent;
  if (sent) sent.state = "waiting";
  await sync();
  await sync();
  expect(alerts()).toHaveLength(1);
});

test("a chat with notifications on says the start of each reply, also of turns this one's user didn't begin", async () => {
  const { a, b, support, builder, onA, sync, alerts } = await linked();
  // The link's own notifications stay off: the bell is enough.
  const key = linkedId(onA, support.id);
  await a.s.call("/notifications", { method: "PATCH", body: { events: { updates: false }, chat: { key, on: true } } });
  await sync();
  await b.s.ask(builder, "hello there");
  await sync();
  await sync();
  await until(() => alerts().length, "the reply");
  expect(alerts()).toHaveLength(1);
  expect(alerts()[0]).toMatchObject({ title: "server: Support", url: `/linked/${onA}/${support.id}` });
  expect(alerts()[0]?.body).toContain("hello there");
});

test("a linked chat's old reply isn't quoted again for a turn whose words aren't passed on", async () => {
  const sent: PushAlert[] = [];
  const alert = linkedAlerts({
    store: { watches: () => true } as never,
    notifier: { notify: async (one: PushAlert) => void sent.push(one) } as never,
    watching: new Watching(),
  });
  const space = { id: "s1" as never, name: "Support", state: "idle" as const };
  const news = { link: { id: "l1", name: "server", notify: false }, space, since: "2030-01-01T00:00:01.000Z" };
  const old = async () => ({ items: [{ kind: "agent" as const, at: "2030-01-01T00:00:00.000Z", text: "before" }] });
  await alert({ ...news, events: ["replied"] }, old);
  expect(sent).toEqual([]);
});

test("the switches of Admin › Notifications and a space in view hold these back too", async () => {
  const { a, b, support, builder, onA, sync, alerts } = await linked();
  a.links.change(onA, { notify: true });
  await a.s.call("/notifications", { method: "PATCH", body: { events: { updates: false } } });
  await b.s.ask(builder, "one");
  await sync();
  await a.s.call("/notifications", { method: "PATCH", body: { events: { updates: true } } });
  let close = () => {};
  const watching = a.s.notifications.watching.watch(
    `${onA}~${support.id}`,
    new Promise<void>((resolve) => {
      close = resolve;
    }),
  );
  await b.s.ask(builder, "two");
  await sync();
  expect(alerts()).toEqual([]);
  close();
  await watching;
});

test("what's watched on its own Meatspace isn't passed on", async () => {
  const { a, b, support, builder, onA, sync, alerts } = await linked();
  a.links.change(onA, { notify: true });
  void b.s.notifications.watching.watch(support.id, new Promise<void>(() => {}));
  await b.s.ask(builder, "seen there");
  await sync();
  expect(alerts()).toEqual([]);
  b.s.notifications.watching.endAll();
});

test("what happens while the other side can't be reached alerts once it's back", async () => {
  const { a, b, builder, onA, state, sync, alerts } = await linked();
  a.links.change(onA, { notify: true });
  state.up = false;
  await b.s.ask(builder, "while cut");
  await sync();
  expect(alerts()).toEqual([]);
  state.up = true;
  await sync();
  expect(alerts()).toHaveLength(1);
});

test("turned on while the other side can't be reached, nothing from before alerts", async () => {
  const { a, b, builder, onA, state, sync, alerts } = await linked();
  state.up = false;
  await b.s.ask(builder, "before it was on");
  await sync();
  const admin = new LinkAdmin({ links: a.links, others: a.others, folder: () => "" } as never);
  await admin.change(onA, { notify: true });
  state.up = true;
  await sync();
  expect(alerts()).toEqual([]);
  await b.s.ask(builder, "after");
  await sync();
  expect(alerts()).toHaveLength(1);
});

test("an id of the other side's that names what every object has is only an id, and a long name is cut", () => {
  const record = newRecord({ name: "server", way: { kind: "accept", key: "k" }, notify: true, heard: {} });
  const spaces = ["constructor", "toString"].map((id) => ({ id, name: id, state: "idle" as const }));
  expect(heardNews(record, { spaces, alerts: {} })).toEqual([]);
  expect(record.heard).toEqual({ constructor: {}, toString: {} });

  const sent: PushAlert[] = [];
  const alert = linkedAlerts({
    store: { alerts: () => true, watches: () => false } as never,
    notifier: { notify: async (one: PushAlert) => void sent.push(one) } as never,
    watching: new Watching(),
  });
  const space = { id: "s1" as never, name: "n".repeat(400), state: "idle" as const };
  alert({ link: { id: "l1", name: "server", notify: true }, space, events: ["updates"] }, nothing);
  expect(sent[0]?.title).toHaveLength(250);
});

test("what a peer says is limited, and an older one says nothing", () => {
  const record = newRecord({ name: "server", way: { kind: "accept", key: "k" }, notify: true });
  const space = { id: "s1", name: "Support", state: "idle" as const };
  const at = (n: number) => ({ s1: { updates: new Date(n * 1000).toISOString() } });
  expect(heardNews(record, { spaces: [space], alerts: at(1) })).toEqual([]);
  expect(heardNews(record, { spaces: [space], alerts: at(2) })).toHaveLength(1);
  expect(heardNews(record, { spaces: [space], alerts: at(2) })).toEqual([]);
  // A release from before: nothing, and it starts afresh after its update.
  expect(heardNews(record, { spaces: [space], alerts: undefined })).toEqual([]);
  expect(record.heard).toBeUndefined();
  expect(heardNews(record, { spaces: [space], alerts: at(3) })).toEqual([]);
  // A block that's over by the time it's heard of needs nobody.
  const blocked = { s1: { blocked: new Date().toISOString() } };
  expect(heardNews(record, { spaces: [space], alerts: blocked })).toEqual([]);
});

test("one link can only set off so many", () => {
  const sent: PushAlert[] = [];
  const alert = linkedAlerts({
    store: { alerts: () => true, watches: () => false } as never,
    notifier: { notify: async (one: PushAlert) => void sent.push(one) } as never,
    watching: new Watching(),
  });
  const space = { id: "s1" as never, name: "Support", state: "idle" as const };
  for (let i = 0; i < 100; i++)
    alert({ link: { id: "l1", name: "server", notify: true }, space, events: ["updates"] }, nothing);
  expect(sent).toHaveLength(30);
  alert({ link: { id: "l2", name: "other", notify: true }, space, events: ["updates"] }, nothing);
  expect(sent).toHaveLength(31);
});

test("only the user turns a link's notifications on", async () => {
  const changed: unknown[] = [];
  const admin = { change: async (_: string, change: unknown) => void changed.push(change) };
  const routes = linkedRoutes(admin as never, {} as never);
  const patch = (agent: boolean) => {
    const app = new Hono()
      .use(async (c, next) => {
        if (agent) c.set("agentSession", "a1");
        await next();
      })
      .route("/", routes);
    const init = { method: "PATCH", body: '{"notify":true}', headers: { "content-type": "application/json" } };
    return app.request("/l1", init);
  };
  // Agents, and what they run with their token: scripts and app_api.
  expect((await patch(true)).status).toBe(403);
  expect(changed).toEqual([]);
  expect((await patch(false)).status).toBe(204);
  expect(changed).toEqual([{ notify: true }]);
  // Nor is it among what another Meatspace's user reaches of this one.
  expect(linkApiRoute("PATCH", "linked/l1")).toBeUndefined();
});

test("a side that's behind is told of once, on both, until this one's level changes", async () => {
  const { a, b, onA, onB, sync, alerts } = await linked();
  const view = () => new Set([a.others.view(a.links.must(onA)).behind, b.others.view(b.links.must(onB)).behind]);
  await sync();
  expect(alerts()).toEqual([]);
  expect(view()).toEqual(new Set([undefined]));

  const url = "/admin/links/server";
  a.links.heardLevel(onA, 0);
  a.links.heardLevel(onA, 0);
  expect(alerts()).toEqual([{ title: "server", body: "Needs an update to work with this Meatspace", url }]);
  a.s.alerts.length = 0;

  // Whatever it says from then on, it isn't told again; the other side of the gap is its own.
  await sync();
  a.links.heardLevel(onA, 0);
  expect(alerts()).toEqual([]);
  a.links.heardLevel(onA, LINK_LEVEL + 1);
  a.links.heardLevel(onA, LINK_LEVEL + 2);
  const us = { title: "server", body: "This Meatspace needs an update to work with it", url: "/admin/overview" };
  expect(alerts()).toEqual([us]);

  await sync();
  expect(view()).toEqual(new Set([undefined]));
});

test("with the other's address typed, the notification opens its update page", async () => {
  const { a, onA, alerts } = await linked();
  a.links.change(onA, { sitesAddress: "https://other.example" });
  a.links.heardLevel(onA, 0);
  expect(alerts().map((alert) => alert.url)).toEqual(["https://other.example/admin/overview"]);
});

test("saying it's another Meatspace doesn't get the other side told of again", async () => {
  const { a, onA, alerts } = await linked();
  a.links.heardLevel(onA, 0);
  a.links.pin(onA, "someone-else");
  a.links.approve(onA);
  a.links.heardLevel(onA, 0);
  expect(alerts()).toHaveLength(1);
});
