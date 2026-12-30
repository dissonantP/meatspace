import { EventEmitter } from "node:events";
import { HOME_SPACE_ID, LINK_LIMITS, type LinkedSpaceChat, Space } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { fakeAgentCommand } from "../agents/testing/fake";
import { makeServer, stopServers, tmp, until } from "../chain/testing/server";
import { AnswerError } from "../machines/link";
import { linkRoutes } from "../net/link-socket";
import { Linking } from "./linking";
import { Others, type OthersOptions } from "./others";
import { Served } from "./served";

// Two servers here: A, linked to B over a stand-in for the machine's client that asks B's link routes.

vi.setConfig({ testTimeout: 90_000 });
const others: Others[] = [];
afterEach(async () => {
  for (const o of others.splice(0)) o.stop();
  await stopServers();
});

/** A server with its links; `linkTo` gives it a machine "box" on which `other`'s Meatspace runs. */
async function meatspace() {
  let linking: Linking | undefined;
  const s = makeServer(undefined, undefined, undefined, undefined, { describeIdle: false, linking: () => linking });
  const dataDir = tmp();
  const served = new Served({
    dataDir,
    spaces: s.spaces,
    spaceAgents: s.spaceAgents,
    agents: s.agents,
    inbox: s.inbox,
    activity: s.activity,
    descriptions: s.descriptions,
  });
  const app = linkRoutes(served);
  let there: ((path: string, body?: string) => Promise<Response>) | undefined;
  const events = new EventEmitter();
  const machines: OthersOptions["machines"] = Object.assign(events, {
    has: (name: string) => name === "box" && !!there,
    connected: (name: string) => name === "box" && !!there,
    wake: () => undefined,
    list: () => (there ? [{ name: "box", connected: true }] : []),
    async ask(_: string, path: string, schema: { parse(v: unknown): never }, init: { body?: string } = {}) {
      const res = await (there as NonNullable<typeof there>)(path.replace("/linked", ""), init.body);
      const body = (await res.json()) as { error?: string };
      if (!res.ok) throw new AnswerError(res.status, body.error ?? "failed");
      return schema.parse(body);
    },
  }) as never;
  const mine = new Others({
    dataDir,
    machines,
    spaces: s.spaces,
    spaceAgents: s.spaceAgents,
    inbox: s.inbox,
    descriptions: s.descriptions,
    own: served.id,
    everyMs: 100_000,
  });
  others.push(mine);
  linking = new Linking({ others: mine, served, inbox: s.inbox, levels: s.levels });
  const linkTo = async (other: { app: ReturnType<typeof linkRoutes> }) => {
    const command = fakeAgentCommand(tmp());
    const host = { command: [command.command, ...command.args], prefix: ["env"], roots: [tmp()], level: "full" };
    expect((await s.call("/hosts/box", { method: "PUT", body: host })).status).toBe(200);
    expect((await s.call("/hosts/box/level", { method: "PUT", body: { level: "full" } })).status).toBe(200);
    there = async (path, body) =>
      other.app.request(path, {
        ...(body && { method: "POST", body, headers: { "content-type": "application/json" } }),
      });
    await mine.sync("box");
  };
  return { s, served, app, others: mine, linkTo };
}

async function linked() {
  const a = await meatspace();
  const b = await meatspace();
  const support = await b.s.createSpace("Support");
  const builder = await b.s.startSpace(support);
  const ours = await a.s.createSpace("Meatspace");
  const lead = await a.s.startSpace(ours);
  await a.linkTo(b);
  const sync = () => a.others.sync("box");
  const inboxOf = async (who: typeof a, id: string) => (await who.s.inboxOf(id)).filter((e) => e.kind !== "briefing");
  const share = () => a.others.share("box", [ours.id]);
  return { a, b, support, builder, ours, lead, sync, inboxOf, share };
}

test("the user sees the spaces there and writes to one as if there", async () => {
  const { a, b, support, builder, sync, inboxOf } = await linked();
  expect(a.others.list()[0]?.spaces.map((s) => s.name)).toEqual(expect.arrayContaining(["Home", "Support"]));
  const sent = await a.others.send("box", support.id, "look at this", { kind: "user" });
  expect(["queued", "delivered"]).toContain(sent.state);
  const [entry] = await inboxOf(b, builder);
  expect(entry).toMatchObject({ kind: "user", text: "look at this", fromHost: "~over" });
  await until(() => b.s.agents.lastMessage(builder)?.includes("look at this"), "delivered");
  await b.s.idle(builder);
  await sync();
  expect(a.others.list()[0]?.spaces.find((s) => s.id === support.id)?.unread).toBe(true);
  const chat: LinkedSpaceChat = await a.others.chat("box", support.id);
  expect(chat.items.map((i) => i.kind)).toContain("you");
  expect(chat.items.at(-1)).toMatchObject({ kind: "agent", text: expect.stringContaining("look at this") });
  expect(chat.pending).toEqual([]);
  expect(a.others.list()[0]?.spaces.find((s) => s.id === support.id)?.unread).toBe(false);
});

test("there, only shared spaces are contacts; what comes from them is never more than Chat only", async () => {
  const { a, b, support, builder, ours, lead, sync, inboxOf, share } = await linked();
  const refused = await b.s.tool(builder, "message_agent", { spaceId: `contact:${ours.id}`, text: "early" });
  expect(refused.result.content[0].text).toContain("no contact");
  await share();
  const listed = await b.s.result(builder, "list_spaces");
  expect(listed.contacts).toEqual([{ spaceId: `contact:${ours.id}`, name: "Meatspace" }]);
  await b.s.result(builder, "message_agent", { spaceId: `contact:${ours.id}`, text: "please improve it" });
  await sync();
  const [entry] = await inboxOf(a, lead);
  expect(entry).toMatchObject({ kind: "linked", fromHost: "~at.box", replyTo: `linked:box:${support.id}` });
  // The machine has Full access; its Meatspace's words don't.
  expect(a.s.levels.ofOrigin("~at.box")).toBe("chat-only");
  expect(a.s.levels.trustedFrom("~at.box")).toBe(false);
  await until(() => a.s.agents.lastMessage(lead)?.includes("please improve it"), "delivered");
  expect(a.s.agents.lastMessage(lead)).toContain("don't run commands, change files");
  expect(a.s.agents.lastMessage(lead)).toContain("is from that agent of the other Meatspace.");

  // Collected once, though what says so is lost.
  await sync();
  await sync();
  expect(await inboxOf(a, lead)).toHaveLength(1);

  // The answer and the answer to that.
  await a.s.idle(lead);
  await a.s.result(lead, "message_agent", { spaceId: entry?.replyTo, text: "done" });
  const got = await until(async () => (await inboxOf(b, builder)).find((e) => e.text === "done"), "the answer");
  expect(got).toMatchObject({ kind: "linked", fromHost: "~over" });
  await b.s.idle(builder);
  await b.s.result(builder, "message_agent", { spaceId: got.replyTo, text: "thanks" });
  await sync();
  expect((await inboxOf(a, lead)).at(-1)).toMatchObject({ text: "thanks", fromHost: "~at.box" });
});

test("a space that isn't shared any more takes nothing, and nothing is taken for a space it names itself", async () => {
  const { a, b, builder, ours, lead, sync, inboxOf, share } = await linked();
  await share();
  await b.s.result(builder, "message_agent", { spaceId: `contact:${ours.id}`, text: "too late" });
  await a.others.share("box", []);
  // Collected and refused, then it's told.
  await sync();
  await sync();
  expect(await inboxOf(a, lead)).toEqual([]);
  await until(async () => (await inboxOf(b, builder)).find((e) => e.text.includes("wasn't taken")), "told");
  // Another one is refused while the first still asks, and let in once it has gone silent.
  const someone = {
    id: "someone",
    contacts: [{ id: HOME_SPACE_ID, name: "Home" }],
    ack: [],
    track: [],
    refused: [],
    holding: [],
  };
  expect(() => b.served.sync(someone)).toThrow("another Meatspace");
  vi.setSystemTime(Date.now() + 3 * 60_000);
  b.served.sync(someone);
  b.served.queue(Space.parse(b.s.spaces.get(HOME_SPACE_ID)).id, { contact: HOME_SPACE_ID }, "uninvited");
  await sync();
  expect(a.s.spaceAgents.of(HOME_SPACE_ID)).toBeUndefined();
  vi.useRealTimers();
});

test("a message sent again is taken once, and words from there are cleaned", async () => {
  const { a, b, support, builder, inboxOf } = await linked();
  const message = { id: "m1", space: support.id, text: "a\u202Eb\u0007c", from: { kind: "user" } };
  const post = () =>
    b.app.request("/v1/messages", {
      method: "POST",
      body: JSON.stringify(message),
      headers: { "content-type": "application/json" },
    });
  await Promise.all([post(), post()]);
  await post();
  expect((await inboxOf(b, builder)).map((e) => e.text)).toEqual(["abc"]);
  b.s.spaces.change(support.id, { name: "Sup\u202Eport" });
  await a.others.sync("box");
  expect(a.others.list()[0]?.spaces.find((s) => s.id === support.id)?.name).toBe("Support");
});

test("what can't be reached waits and goes later; a machine that was removed is forgotten", async () => {
  const { a, b, support, builder, sync, inboxOf } = await linked();
  // As the client answers while the Meatspace there restarts.
  const down = { app: { request: () => Promise.resolve(Response.json({ error: "gone" }, { status: 503 })) } as never };
  await a.linkTo(down);
  expect((await a.others.send("box", support.id, "later", { kind: "user" })).state).toBe("waiting");
  await a.linkTo(b);
  // Not at once: what didn't get through is tried again a little later.
  vi.setSystemTime(Date.now() + 60_000);
  await sync();
  expect((await inboxOf(b, builder)).map((e) => e.text)).toContain("later");
  vi.useRealTimers();
  expect((await a.s.call("/hosts/box", { method: "DELETE" })).status).toBe(204);
  expect(a.s.levels.ofOrigin("~at.box")).toBe("isolated");
});

test("a message taken out there before its agent got it is shown as not sent", async () => {
  const { a, b, support, builder, sync } = await linked();
  expect(
    (await b.s.call(`/agents/sessions/${builder}/prompt`, { method: "POST", body: { text: "stuck turn" } })).status,
  ).toBe(202);
  await a.others.send("box", support.id, "never read", { kind: "user" });
  b.s.inbox.withdraw((e) => e.to === builder);
  await sync();
  const chat = await a.others.chat("box", support.id);
  expect(chat.pending).toEqual([expect.objectContaining({ text: "never read", state: "failed" })]);
  a.others.dismiss("box", chat.pending[0]?.id as string);
  expect((await a.others.chat("box", support.id)).pending).toEqual([]);
});

test("another Meatspace starts with nothing that was shared or written for the one before", async () => {
  const { b, builder, ours, share } = await linked();
  await share();
  await b.s.result(builder, "message_agent", { spaceId: `contact:${ours.id}`, text: "for the first" });
  vi.setSystemTime(Date.now() + 3 * 60_000);
  const second = { id: "second", contacts: [], ack: [], track: [], refused: [], holding: [] };
  expect(b.served.sync(second).outbox).toEqual([]);
  expect(b.served.contacts()).toEqual([]);
  vi.useRealTimers();
});

test("on an isolated machine nothing from its Meatspace counts; an agent is told its message wasn't delivered", async () => {
  const { a, b, support, lead, sync, inboxOf } = await linked();
  expect((await a.s.call("/hosts/box/level", { method: "PUT", body: { level: "isolated" } })).status).toBe(200);
  expect(a.s.levels.ofOrigin("~at.box")).toBe("isolated");
  expect(JSON.stringify(await a.s.result(lead, "list_spaces"))).not.toContain(`linked:box:${support.id}`);
  expect((await a.s.call("/hosts/box/level", { method: "PUT", body: { level: "full" } })).status).toBe(200);
  expect(JSON.stringify(await a.s.result(lead, "list_spaces"))).toContain(`linked:box:${support.id}`);
  await a.linkTo({ app: { request: () => Promise.resolve(Response.json({}, { status: 503 })) } as never });
  await a.s.result(lead, "message_agent", { spaceId: `linked:box:${support.id}`, text: "are you there" });
  vi.setSystemTime(Date.now() + 60_000);
  await a.linkTo({
    app: {
      request: (path: string, init?: RequestInit) =>
        path.endsWith("/messages")
          ? Promise.resolve(Response.json({ error: "no" }, { status: 404 }))
          : b.app.request(path, init),
    } as never,
  });
  await sync();
  vi.useRealTimers();
  const told = await until(async () => (await inboxOf(a, lead)).find((e) => e.sender === "Meatspace"), "told");
  expect(told.text).toContain("wasn't delivered");
});

test("an agent's message starts no agent there, and what can't be taken yet doesn't hold up the rest", async () => {
  const { a, b, builder, ours, lead, sync, inboxOf, share } = await linked();
  const idle = await b.s.createSpace("Idle");
  await sync();
  await a.s.result(lead, "list_spaces");
  const refused = await a.s.tool(lead, "message_agent", { spaceId: `linked:box:${idle.id}`, text: "start" });
  expect(refused.result.content[0].text).toContain("only the user can start it");
  expect(b.s.spaceAgents.of(idle.id)).toBeUndefined();

  const unstarted = await a.s.createSpace("Unstarted");
  await a.others.share("box", [unstarted.id, ours.id]);
  for (let i = 0; i < LINK_LIMITS.collect; i++) b.served.queue(idle.id, { contact: unstarted.id }, `held ${i}`);
  await b.s.result(builder, "message_agent", { spaceId: `contact:${ours.id}`, text: "behind them" });
  await sync();
  await sync();
  expect((await inboxOf(a, lead)).map((e) => e.text)).toContain("behind them");
  await share();
});
