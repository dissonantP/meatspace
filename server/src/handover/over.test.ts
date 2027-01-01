import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_SPACE_ID } from "@meatspace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { stopServers, tmp, until } from "../chain/testing/server";
import { link, type Meatspace, meatspace } from "../linked/testing";

// Two made-up Meatspaces in one process: the old one hands over spaces on the machine "box", the new one is that machine.

const made: Meatspace[] = [];
afterEach(async () => {
  for (const m of made.splice(0)) {
    m.others.stop();
    m.giving.stop();
  }
  await stopServers();
});

const AT = "2026-01-01T00:00:00.000Z";

/** Both, linked; on the old one a space with a subspace, their agents, a chat and a schedule. */
async function setUp() {
  const old = await meatspace(made);
  const box = await meatspace(made);
  await old.addBox();
  const to = link(old, box, "Box", "Old");
  const folder = join(box.s.dirs.projects, "work");
  mkdirSync(folder);
  writeFileSync(join(folder, "code.txt"), "the work");
  const host = "box";
  const top = old.s.spaces.create({
    parentId: HOME_SPACE_ID,
    name: "Moved",
    settings: { host, folder: { kind: "existing", path: folder } },
  });
  const child = old.s.spaces.create({ parentId: top.id, name: "Child", settings: { host } });
  const session = randomUUID();
  old.s.registry.add({ id: session, cwd: folder, title: "t", createdAt: AT, spaceId: top.id, host, mode: "auto" });
  old.s.activity.record(session, { type: "session_created", cwd: folder, spaceId: top.id, host });
  old.s.activity.record(session, { type: "prompt", text: "the first thing" });
  old.s.registry.update(session, { asleep: true });
  const transcripts = join(box.s.dirs.projects, "-made-up");
  mkdirSync(transcripts);
  writeFileSync(join(transcripts, `${session}.jsonl`), "{}\n");
  mkdirSync(join(box.client.attachments, top.id));
  writeFileSync(join(box.client.attachments, top.id, "a.txt"), "attached");
  writeFileSync(join(box.client.siteStorage, `${top.id}.json`), '[["k","v"]]');
  const picked = { link: to.onA, space: top.id, scope: "below" as const };
  return { old, box, to, top, child, session, folder, picked };
}
type Made = Awaited<ReturnType<typeof setUp>>;

/** What a client watching the session's chat is sent first. */
async function chatOf(m: Meatspace, id: string) {
  const sent: unknown[] = [];
  (await m.s.agents.view(id)).subscribe((e) => sent.push(e))();
  return sent;
}

/** The connection breaks at `verb`: before it gets there, or on the way back. */
function breakAt({ box, to }: Made, verb: string, way: "asking" | "answering") {
  const whole = box.channels.get(to.onB) as NonNullable<ReturnType<Meatspace["channels"]["get"]>>;
  box.channels.set(to.onB, () => {
    const app = whole();
    return (
      app &&
      ({
        request: async (path: string, init: RequestInit) => {
          const hit = JSON.parse(String(init.body)).verb === verb;
          if (hit && way === "asking") throw new Error("cut");
          const res = await app.request(path, init);
          if (hit) throw new Error("cut");
          return res;
        },
      } as never)
    );
  });
  return () => box.channels.set(to.onB, whole);
}

const nothingOn = ({ box, top, child, session }: Made) => {
  expect([box.s.spaces.has(top.id), box.s.spaces.has(child.id)]).toEqual([false, false]);
  expect(box.s.registry.get(session)).toBeUndefined();
  expect(box.s.activity.has(session)).toBe(false);
};

/** Whether the old one still takes a message for the space's agent. */
const takes = async ({ old, session }: Made) => (await old.s.prompt(session, "more")).status !== 409;

async function start(m: Made) {
  const grant = await m.old.giving.grant(m.picked);
  const taker = m.box.takingSide();
  const seen = (await taker.preflight(m.to.onB)).offer?.seen as string;
  const take = (under = HOME_SPACE_ID) => taker.take({ link: m.to.onB, grant: grant.id, seen, under });
  return { grant, taker, take };
}

const state = (m: Made) => m.old.giving.list().map((g) => g.state);

function arrived(m: Made) {
  const { box, top, child, session, folder } = m;
  expect(box.s.spaces.get(top.id)).toMatchObject({ name: "Moved", parentId: HOME_SPACE_ID });
  expect(box.s.spaces.get(top.id).settings).toMatchObject({ folder: { kind: "existing", path: folder } });
  expect(box.s.spaces.get(top.id).settings.host).toBeUndefined();
  expect(box.s.spaces.get(child.id).parentId).toBe(top.id);
  expect(box.s.registry.get(session)).toMatchObject({ spaceId: top.id, asleep: true });
  expect(box.s.activity.events(session).map((e) => e.type)).toEqual(["session_created", "prompt"]);
}

describe("a hand-over between two Meatspaces", () => {
  it("shows what would run, takes everything, and leaves a read-only copy that removes without touching files", async () => {
    const m = await setUp();
    const { old, box, top, child, session, folder } = m;
    old.s.notifications.store.change({ senders: [top.id] });
    const grant = await old.giving.grant(m.picked);
    const taker = box.takingSide();
    const { offer } = await taker.preflight(m.to.onB);
    expect(offer).toMatchObject({ grant: grant.id, blockers: [] });
    expect(offer?.notes).toContain("Moved: may still send you notifications");
    expect(offer?.spaces.map((s) => s.name)).toEqual(["Moved", "Child"]);
    nothingOn(m);
    expect(state(m)).toEqual(["offered"]);

    const seen = offer?.seen as string;
    const taking = await taker.take({ link: m.to.onB, grant: grant.id, seen, under: HOME_SPACE_ID });
    expect(taking).toMatchObject({ state: "done" });
    expect(state(m)).toEqual(["done"]);
    arrived(m);
    expect(box.s.notifications.store.settings().senders).toEqual([top.id]);
    expect(await takes(m)).toBe(false);
    expect(() => old.s.spaces.change(top.id, { name: "Other" })).toThrow(/handed/);
    expect(old.s.spaces.get(top.id).settings.folder).toBeUndefined();

    old.giving.remove(grant.id);
    expect([old.s.spaces.has(top.id), old.s.spaces.has(child.id), old.s.activity.has(session)]).toEqual([
      false,
      false,
      false,
    ]);
    expect(readFileSync(join(folder, "code.txt"), "utf8")).toBe("the work");
    arrived(m);
  });

  for (const [verb, way] of [
    ["pull", "asking"],
    ["pull", "answering"],
    ["commit", "asking"],
    ["commit", "answering"],
    ["done", "asking"],
    ["done", "answering"],
  ] as const)
    it(`ends with them on one side after a break ${way} to ${verb} and a restart`, async () => {
      const m = await setUp();
      const { take } = await start(m);
      const mend = breakAt(m, verb, way);
      await take().catch(() => undefined);
      // Never both: what's here is only there once the old one no longer takes a message.
      if (m.box.s.spaces.has(m.top.id)) expect(await takes(m)).toBe(false);
      else nothingOn(m);
      mend();
      const restarted = m.box.takingSide();
      await restarted.resume();
      if (verb === "pull") {
        // Nothing was kept here, so the old one holds them until it gives them up.
        nothingOn(m);
        for (const g of m.old.giving.list()) m.old.giving.cancel(g.id);
        expect(await takes(m)).toBe(true);
        return;
      }
      arrived(m);
      expect(await takes(m)).toBe(false);
      expect(state(m)).toEqual(["done"]);
      expect(restarted.status()).toMatchObject({ state: "done" });
    });

  it("takes spaces whose folder or transcript is gone, their agents starting new conversations", async () => {
    const m = await setUp();
    const { old, box, top, session, to } = m;
    const host = "box";
    // Under `top`: one without its folder, one without its transcript, one without either.
    const made = ["NoFolder", "NoChat", "Neither"].map((name) => {
      const folder = join(box.s.dirs.projects, name);
      const has = name === "NoChat";
      if (has) mkdirSync(folder);
      const space = old.s.spaces.create({
        parentId: top.id,
        name,
        settings: { host, folder: { kind: "existing", path: folder } },
      });
      const id = randomUUID();
      old.s.registry.add({ id, cwd: folder, title: name, createdAt: AT, spaceId: space.id, host, asleep: true });
      old.s.activity.record(id, { type: "session_created", cwd: folder, spaceId: space.id, host });
      old.s.activity.record(id, { type: "prompt", text: `said to ${name}` });
      if (name === "NoFolder") writeFileSync(join(box.s.dirs.projects, "-made-up", `${id}.jsonl`), "{}\n");
      return { name, space, id };
    });
    const grant = await old.giving.grant(m.picked);
    const taker = box.takingSide();
    const { offer } = await taker.preflight(to.onB);
    expect(offer?.blockers).toEqual([]);
    expect(offer?.notes).toContain("NoFolder, Neither: the old folder is gone, so a new, empty one is made");
    expect(offer?.notes).toContain(
      "NoFolder, NoChat, Neither: the agent starts a new conversation and won't remember the chat, which still comes along",
    );
    await taker.take({ link: to.onB, grant: grant.id, seen: offer?.seen as string, under: HOME_SPACE_ID });
    expect(box.s.registry.get(session)?.lost).toBeUndefined();
    expect(box.s.registry.get(made[1]?.id as string)?.lost).toBe(true);
    for (const { name, space, id } of made) {
      expect(box.s.spaces.get(space.id).settings.folder === undefined).toBe(name !== "NoChat");
      const sent = await box.s.call(`/spaces/${space.id}/agent/prompt`, { method: "POST", body: { text: "go on" } });
      expect(sent.status, await sent.clone().text()).toBe(202);
      const fresh = await until(() => {
        const agent = box.s.spaceAgents.of(space.id);
        return agent && agent.id !== id && agent.state === "idle" ? agent : undefined;
      }, `${name}'s new agent`);
      // The old chat shows above the new one, also once it has slept and been loaded again.
      const chat = async () => JSON.stringify(await chatOf(box, fresh.id));
      expect(await chat()).toContain(`said to ${name}`);
      expect(await chat()).toContain("go on");
      await box.s.agents.sleepNow(fresh.id);
      await box.s.agents.wake(fresh.id);
      expect(await chat()).toContain(`said to ${name}`);
    }
  });

  it("goes back to the old one when it's given up before the commit, also after its restart", async () => {
    const m = await setUp();
    const { grant, take } = await start(m);
    const mend = breakAt(m, "commit", "asking");
    await take().catch(() => undefined);
    m.old.restartGiving();
    expect(await takes(m)).toBe(false);
    mend();
    m.old.giving.cancel(grant.id);
    const restarted = m.box.takingSide();
    await restarted.resume();
    expect(restarted.status()).toBeUndefined();
    nothingOn(m);
    expect(await takes(m)).toBe(true);
  });

  it("gives an offer up by itself after an hour", async () => {
    const m = await setUp();
    let time = Date.now();
    m.old.restartGiving(() => time);
    await m.old.giving.grant(m.picked);
    time += 61 * 60_000;
    expect(await m.box.takingSide().preflight(m.to.onB)).toEqual({});
    expect(m.old.giving.list()).toEqual([]);
  });

  it("closes the open terminals of the spaces when offered so, or once offered, as they keep it from being taken", async () => {
    const m = await setUp();
    const { old, box, top, child, to, picked } = m;
    const here = old.s.spaces.create({ parentId: HOME_SPACE_ID, name: "Stays" });
    const open = (id: string, spaceId: string) => old.terminals.push({ id, spaceId });
    open("one", top.id);
    open("other", here.id);
    expect((await old.giving.pick(picked)).terminals).toMatchObject([{ id: top.id }]);

    const grant = await old.giving.grant({ ...picked, closeTerminals: true });
    expect(old.terminals.map((t) => t.id)).toEqual(["other"]);

    open("later", child.id);
    expect((await old.giving.listed())[0]?.terminals).toMatchObject([{ name: "Child" }]);
    const blocked = (await box.takingSide().preflight(to.onB)).offer?.blockers;
    expect(blocked?.join()).toMatch(/A terminal is open in Child/);
    await old.giving.closeTerminals(grant.id);
    expect((await box.takingSide().preflight(to.onB)).offer?.blockers).toEqual([]);
    expect(old.terminals.map((t) => t.id)).toEqual(["other"]);
  });

  it("says why it can't, and leaves the old one as it was", async () => {
    const m = await setUp();
    m.box.s.spaces.create({ parentId: HOME_SPACE_ID, name: "Moved" });
    const { take } = await start(m);
    await expect(take()).rejects.toThrow(/named Moved is already there/);
    expect(state(m)).toEqual(["offered"]);
    nothingOn(m);
    expect(await takes(m)).toBe(true);
    const local = m.old.s.spaces.create({
      parentId: HOME_SPACE_ID,
      name: "Local",
      settings: { folder: { kind: "existing", path: tmp() } },
    });
    const { problems } = await m.old.giving.pick({ space: local.id, scope: "below" });
    expect(problems.join()).toMatch(/Move to the other Meatspace's machine first: Local/);
  });

  it("keeps the link while a hand-over over it isn't finished, on both sides", async () => {
    const m = await setUp();
    const { take, taker } = await start(m);
    // The commit gets there and its answer is lost: they're given up, and nothing is taken in yet.
    const mend = breakAt(m, "commit", "answering");
    await take().catch(() => undefined);
    expect(state(m)).toEqual(["committed"]);
    expect(() => m.old.links.remove(m.to.onA)).toThrow(/hasn't confirmed/);
    expect(() => m.box.links.remove(m.to.onB)).toThrow(/isn't finished/);
    mend();
    await taker.resume();
    await m.box.takingSide().resume();
    arrived(m);
    m.old.links.remove(m.to.onA);
    m.box.links.remove(m.to.onB);
  });

  it("takes the offer back when another Meatspace turns up on the link", async () => {
    const m = await setUp();
    await m.old.giving.grant(m.picked);
    m.old.links.pin(m.to.onA, "another");
    m.old.links.approve(m.to.onA);
    expect(m.old.giving.list()).toEqual([]);
  });

  it("lets the link go after a cancel, and takes a waiting offer with it", async () => {
    const m = await setUp();
    const { grant, take } = await start(m);
    const mend = breakAt(m, "commit", "asking");
    await take().catch(() => undefined);
    expect(() => m.old.links.remove(m.to.onA)).toThrow(/Cancel the hand-over/);
    mend();
    m.old.giving.cancel(grant.id);
    await m.old.giving.grant(m.picked);
    m.old.links.remove(m.to.onA);
    expect(m.old.giving.list()).toEqual([]);
  });

  it("leaves the old copy asking for nothing and refusing every write", async () => {
    const m = await setUp();
    const { old, top, session } = m;
    const stays = old.s.spaces.create({ parentId: HOME_SPACE_ID, name: "Stays" });
    const job = (spaceId: string) => ({
      name: "daily",
      spaceId,
      schedule: "0 9 * * *",
      action: { kind: "prompt", text: "go" },
    });
    const post = (path: string, body: object, method = "POST") => old.s.call(path, { method, body });
    const made = await post("/tasks", job(top.id));
    expect(made.status).toBe(201);
    const { id: task } = (await made.json()) as { id: string };
    old.s.spaces.markNeedsYou(top.id, true);
    const { take } = await start(m);
    await take();

    expect(old.s.spaces.get(top.id).settings.needsYou).toBe(false);
    const board = await (await old.s.call("/requests/all")).json();
    expect(JSON.stringify(board)).not.toContain(top.id);
    // The new side has it still.
    expect(m.box.s.spaces.get(top.id).settings.needsYou).toBe(true);

    const refused: [string, object, string?][] = [
      ["/tasks", job(top.id)],
      [`/tasks/${task}`, { ...job(top.id), enabled: true }, "PUT"],
      [`/tasks/${task}`, { enabled: true }, "PATCH"],
      [`/tasks/${task}`, {}, "DELETE"],
      [`/tasks/${task}/run`, {}],
      [`/tasks/${task}/here`, {}],
      ["/requests", { space: top.id, title: "do it" }],
      [
        "/subscriptions",
        { watcher: session, scope: { kind: "space", spaceId: stays.id }, delivery: { mode: "manual" } },
      ],
      [`/agents/sessions/${session}/wake`, {}],
      [`/agents/sessions/${session}/model`, { model: "x" }, "PUT"],
      [`/agents/sessions/${session}`, {}, "DELETE"],
      ["/agents/sessions", { spaceId: top.id }],
      ["/flows", { name: "x", space: top.id }],
      [`/tasks?space=${top.id}`, {}],
      // Not one that can be decoded, beside one that names the space.
      [`/agents/sessions/%zz`, { spaceId: top.id }, "DELETE"],
      ["/terminals", { spaceId: top.id }],
    ];
    for (const [path, body, method] of refused)
      expect([path, method, (await post(path, body, method)).status]).toEqual([path, method, 409]);
    // Whatever it says it is: a route reads it as JSON all the same.
    const plain = { method: "POST", headers: { "content-type": "text/plain" }, body: { name: "x", space: top.id } };
    expect((await old.s.call("/flows", plain)).status).toBe(409);
    expect((await post("/tasks", job(stays.id))).status).toBe(201);
    expect((await post("/requests", { space: stays.id, title: "do it" })).status).toBe(201);
    expect((await old.s.call("/agents/sessions/%zz", { method: "DELETE" })).status).toBeLessThan(500);
  });

  it("leaves the user's own view of the old copy to them: its pins come off, and it has no news", async () => {
    const m = await setUp();
    const { old, top } = m;
    const pin = { space: top.id, tab: "chat" };
    expect((await old.s.call(`/settings/pins/${top.id}/chat`, { method: "PUT" })).status).toBe(200);
    old.s.updates.handover().import([top.id], { spaces: new Set([top.id]) } as never);
    const news = async () => JSON.stringify(await (await old.s.call("/spaces/whats-new")).json());
    expect(await news()).toContain(top.id);
    const { take } = await start(m);
    await take();

    expect(await news()).not.toContain(top.id);
    const gone = await old.s.call(`/settings/pins/${pin.space}/${pin.tab}`, { method: "DELETE" });
    expect([gone.status, await gone.json()]).toEqual([200, { pins: [] }]);
  });

  /** What was fetched and set aside here, as it isn't known that the old one still has it. */
  const aside = (m: Made) => readdirSync(m.box.dataDir).filter((f) => f.startsWith("handover-bundle.json."));

  it("can be given up when the old one dropped the offer and the link: nothing here, and the link is free", async () => {
    const m = await setUp();
    const { grant, taker, take } = await start(m);
    breakAt(m, "commit", "asking");
    await take().catch(() => undefined);
    m.old.giving.cancel(grant.id);
    m.old.links.remove(m.to.onA);
    expect(() => m.box.links.remove(m.to.onB)).toThrow(/isn't finished/);
    expect(taker.status()).toMatchObject({ state: "waiting", givable: true });

    await taker.giveUpNow();
    expect(taker.status()).toBeUndefined();
    nothingOn(m);
    expect(aside(m)).toEqual([`handover-bundle.json.${grant.id}`]);
    m.box.links.remove(m.to.onB);
    await m.box.takingSide().resume();
    nothingOn(m);
  });

  it("never runs on both sides after being given up, though the old one had handed them over", async () => {
    const m = await setUp();
    const { grant, taker, take } = await start(m);
    breakAt(m, "commit", "answering");
    await take().catch(() => undefined);
    expect(state(m)).toEqual(["committed"]);
    const whole = m.box.channels.get(m.to.onB) as never;
    m.box.channels.delete(m.to.onB);

    await taker.giveUpNow();
    m.box.channels.set(m.to.onB, whole);
    await m.box.takingSide().resume();
    nothingOn(m);
    expect(await takes(m)).toBe(false);
    expect(aside(m)).toEqual([`handover-bundle.json.${grant.id}`]);
  });

  it("isn't given up when the old one says it has handed them over: they come in", async () => {
    const m = await setUp();
    const { take, taker } = await start(m);
    const mend = breakAt(m, "commit", "answering");
    await take().catch(() => undefined);
    mend();
    await expect(taker.giveUpNow()).rejects.toThrow(/finishes by itself/);
    await taker.resume();
    arrived(m);
  });

  it("is given up there too when the old one can still be asked", async () => {
    const m = await setUp();
    const { take, taker } = await start(m);
    const mend = breakAt(m, "commit", "asking");
    await take().catch(() => undefined);
    expect(await takes(m)).toBe(false);
    mend();
    await taker.giveUpNow();
    nothingOn(m);
    expect(await takes(m)).toBe(true);
  });

  it("sets aside what was fetched when, after the commit was asked, nothing is known of the grant", async () => {
    const m = await setUp();
    const { grant, take } = await start(m);
    const mend = breakAt(m, "commit", "asking");
    await take().catch(() => undefined);
    mend();
    // As another Meatspace on the same link would answer.
    m.old.giving.cancel(grant.id);
    await m.box.takingSide().resume();
    nothingOn(m);
    expect(aside(m)).toEqual([`handover-bundle.json.${grant.id}`]);
  });

  it("copies what the client there kept, leaving the originals", async () => {
    const m = await setUp();
    const { take } = await start(m);
    await take();
    const stored = join(m.box.dataDir, "link-site-storage", m.to.onB, `${m.top.id}.json`);
    expect(readFileSync(stored, "utf8")).toBe('[["k","v"]]');
    const script = m.box.takingSide().siteData(m.top.id);
    expect(script).toContain('[["k","v"]]');
    expect(m.box.takingSide().siteData(m.child.id)).toBeUndefined();
    expect(readFileSync(join(m.box.dataDir, "attachments", m.top.id, "a.txt"), "utf8")).toBe("attached");
    expect(existsSync(join(m.box.client.attachments, m.top.id, "a.txt"))).toBe(true);
  });

  it("takes them after the commit whatever changed here meanwhile", async () => {
    const m = await setUp();
    const { take } = await start(m);
    const place = m.box.s.spaces.create({ parentId: HOME_SPACE_ID, name: "Place" });
    const mend = breakAt(m, "commit", "answering");
    await take(place.id).catch(() => undefined);
    m.box.s.spaces.delete(place.id);
    m.box.s.spaces.create({ parentId: HOME_SPACE_ID, name: "Moved" });
    rmSync(m.folder, { recursive: true });
    mend();
    const restarted = m.box.takingSide();
    await restarted.resume();
    expect(restarted.status()).toMatchObject({ state: "done" });
    expect(m.box.s.spaces.get(m.top.id)).toMatchObject({ name: "Moved (2)", parentId: HOME_SPACE_ID });
    expect(restarted.status()?.notes?.join("\n")).toMatch(/under Home[\s\S]*isn't there[\s\S]*Moved \(2\)/);
  });

  it("refuses what differs from what was looked at, and leaves the old one as it was", async () => {
    const m = await setUp();
    const { take } = await start(m);
    m.old.s.spaces.change(m.child.id, { settings: { preamble: "Do something else." } });
    await expect(take()).rejects.toThrow(/changed since you looked/);
    expect(state(m)).toEqual(["offered"]);
    nothingOn(m);
    expect(await takes(m)).toBe(true);
  });

  it("looks again at the pull at which spaces go, and at a move", async () => {
    const m = await setUp();
    const { grant, take } = await start(m);
    m.old.moving.add(m.child.id);
    await expect(take()).rejects.toThrow(/Child is being moved/);
    m.old.moving.clear();
    const added = m.old.s.spaces.create({ parentId: m.top.id, name: "Later", settings: { host: "box" } });
    await expect(m.old.giving.answer(m.to.onA, { verb: "pull", id: grant.id })).rejects.toThrow(/changed since/);
    expect(state(m)).toEqual(["offered"]);
    expect(m.old.s.spaces.held(added.id)).toBeUndefined();
  });

  it("isn't committed while a pull is being answered", async () => {
    const m = await setUp();
    const { grant } = await start(m);
    const ask = (verb: "pull" | "commit") => m.old.giving.answer(m.to.onA, { verb, id: grant.id });
    await ask("pull");
    const again = ask("pull");
    await expect(ask("commit")).rejects.toThrow(/still being sent/);
    await again;
    await ask("commit");
    expect(state(m)).toEqual(["committed"]);
  });

  it("shows what waits for an agent, and won't leave a Codex agent's messages behind", async () => {
    const m = await setUp();
    const waits = (to: string, text: string) =>
      m.old.s.inbox.add({ to, kind: "user", from: null, text, toSpace: m.top.id, origin: { by: "user", at: "" } });
    const codex = randomUUID();
    m.old.s.registry.add({
      id: codex,
      cli: "codex",
      cwd: m.folder,
      title: "c",
      createdAt: AT,
      spaceId: m.child.id,
      host: "box",
      asleep: true,
    });
    await m.old.giving.grant(m.picked);
    // Held, so that nothing delivers them meanwhile.
    m.old.s.agents.holdForMove([m.top.id, m.child.id], "box");
    waits(m.session, "when you're back");
    const taker = m.box.takingSide();
    const { offer } = await taker.preflight(m.to.onB);
    expect(offer?.runs).toContainEqual({ space: "Moved", what: "Waiting message", text: "when you're back" });
    waits(codex, "and you");
    expect((await taker.preflight(m.to.onB)).offer?.blockers.join()).toMatch(/Child's agent has messages waiting/);
  });
});

describe("what a handed space runs", () => {
  /** A workflow whose step a role runs. */
  function workflow(m: Meatspace, name: string, role: string) {
    const made = m.s.flows.create(name);
    const step = {
      id: "step",
      type: "subAgent" as const,
      name: "step",
      position: { x: 200, y: 0 },
      data: { description: "d", prompt: "Ship it.", commandFilePath: `role:${role}` },
    };
    const [start, end] = made.definition.nodes;
    return m.s.flows.update(made.id, made.version, { ...made.definition, nodes: [start, step, end] as never });
  }

  /** On the old one: a role, a workflow of it, and schedules; on the new one a different workflow of that name. */
  async function withSchedules() {
    const m = await setUp();
    const { old, box, top } = m;
    old.s.roles.create({ id: "writer", name: "writer", description: "Writes", prompt: "Write well." });
    const flow = workflow(old, "deploy", "writer");
    box.s.flows.create("deploy");
    const add = (name: string, action: object, enabled = true) =>
      old.s.tasks.create({ name, spaceId: top.id, schedule: "0 0 1 1 *", action, enabled } as never);
    const run = add("release", { kind: "workflow", workflow: flow.id });
    const slash = add("slash", { kind: "prompt", text: "/deploy now" });
    const paused = add("paused", { kind: "prompt", text: "later" }, false);
    const command = add("sweep", { kind: "process", command: "true" });
    // Saved for the old Meatspace's own machine, as one without a machine is.
    const server = { ...command, id: randomUUID(), name: "server-sweep", machine: undefined };
    old.s.tasks
      .handover()
      .import([server], { spaces: new Set([top.id]), words: (t: string) => t, folder: (p: string) => p } as never);
    return { ...m, flow, run, slash, paused, command, server };
  }

  const ran = (m: Meatspace, task: string) => m.s.activity.events(`task-${task}`);

  it("shows it all, then brings the workflow and its role, and leaves schedules on or off as they were", async () => {
    const m = await withSchedules();
    const { old, box, top, flow, run, slash, paused, command, server, to } = m;
    const grant = await old.giving.grant(m.picked);
    const taker = box.takingSide();
    const { offer } = await taker.preflight(to.onB);
    expect(offer?.blockers).toEqual([]);
    const shown = (what: string) => offer?.runs.find((r) => r.what.startsWith(what))?.text;
    expect(shown("Workflow deploy-2")).toContain("Ship it.");
    expect(shown("Role file writer.md")).toContain("Write well.");
    expect(shown("Schedule slash · 0 0 1 1 * · on")).toBe("/deploy-2 now");
    expect(shown("Schedule paused · 0 0 1 1 * · off")).toBe("later");
    expect(shown("Schedule server-sweep · 0 0 1 1 * · off")).toBe("true");
    expect(offer?.notes.join("\n")).toMatch(/named deploy is already here, so theirs arrives as deploy-2/);
    expect(offer?.notes.join("\n")).toMatch(/server-sweep runs its command on a machine that isn't coming/);
    // Nothing is written by looking.
    expect(box.s.flows.list().map((f) => f.name)).toEqual(["deploy"]);
    expect(box.s.roles.text("writer")).toBeUndefined();

    await taker.take({ link: to.onB, grant: grant.id, seen: offer?.seen as string, under: HOME_SPACE_ID });
    const taken = box.s.flows.find("deploy-2");
    expect(box.s.roles.text("writer")).toBe(old.s.roles.text("writer"));
    const tasks = new Map(box.s.tasks.list().map((t) => [t.id, t]));
    expect(tasks.get(run.id)).toMatchObject({ enabled: true, action: { workflow: taken.id } });
    expect(tasks.get(slash.id)).toMatchObject({ enabled: true, action: { text: "/deploy-2 now" } });
    expect(tasks.get(command.id)?.enabled).toBe(true);
    expect(tasks.get(paused.id)?.enabled).toBe(false);
    expect(tasks.get(server.id)?.enabled).toBe(false);
    expect(box.s.flows.uses.of(top.id)).toEqual([]);
    // The old side keeps its own, and runs nothing of theirs.
    expect(old.s.flows.find("deploy").id).toBe(flow.id);
    expect(old.s.tasks.list().filter((t) => t.enabled)).toEqual([]);
    expect(box.s.tasks.get(run.id).nextRun).toBeDefined();
    expect(ran(box, run.id)).toEqual([]);
  });

  it("keeps a schedule an agent of that machine wrote the machine's own, and names one that arrives held", async () => {
    const m = await setUp();
    const { old, box, top, to } = m;
    const action = { kind: "prompt" as const, text: "sweep" };
    const add = (name: string, writer: string) =>
      old.s.tasks.create({ name, spaceId: top.id, schedule: "0 0 1 1 *", action, enabled: true }, { writer });
    const early = add("early", "box");
    const stranger = add("stranger", "hub");
    const grant = await old.giving.grant(m.picked);
    const taker = box.takingSide();
    const { offer } = await taker.preflight(to.onB);
    const held = offer?.notes.filter((n) => n.includes("asks you instead"));
    expect(held).toEqual([expect.stringContaining("Moved: schedule stranger")]);

    await taker.take({ link: to.onB, grant: grant.id, seen: offer?.seen as string, under: HOME_SPACE_ID });
    const tasks = new Map(box.s.tasks.list().map((t) => [t.id, t]));
    expect(tasks.get(early.id)?.fromHost).toBeUndefined();
    expect(tasks.get(stranger.id)?.fromHost).toMatch(/\.limited$/);
  });

  it("runs once, on the new side, a time that passed during the move", async () => {
    const m = await withSchedules();
    const { old, box, run, slash, to } = m;
    const twoYearsAgo = Date.now() - 2 * 365 * 24 * 60 * 60_000;
    old.s.scheduler.since(`task:${run.id}`, twoYearsAgo);
    const grant = await old.giving.grant(m.picked);
    const taker = box.takingSide();
    const seen = (await taker.preflight(to.onB)).offer?.seen as string;
    await taker.take({ link: to.onB, grant: grant.id, seen, under: HOME_SPACE_ID });
    const started = await until(
      () => ran(box, run.id).find((e) => e.type === "task_run_ended"),
      "the missed run on the new side",
    );
    expect(started).toMatchObject({ outcome: "ok" });
    expect(ran(box, run.id).filter((e) => e.type === "task_run_started")).toHaveLength(1);
    expect(ran(box, slash.id)).toEqual([]);
    expect(ran(old, run.id)).toEqual([]);
  });

  it("runs nothing on the old side while it holds them", async () => {
    const m = await withSchedules();
    const { old, run } = m;
    const { take } = await start(m);
    breakAt(m, "commit", "asking");
    await take().catch(() => undefined);
    expect(state(m)).toEqual(["frozen"]);
    old.s.tasks.runNow(run.id, { byUser: true });
    const ended = await until(() => ran(old, run.id).find((e) => e.type === "task_run_ended"), "the refusal");
    expect(ended).toMatchObject({ outcome: "failed", error: expect.stringMatching(/handed/) });
  });

  it("keeps a time that came while it held them, through a second pull", async () => {
    const m = await withSchedules();
    const { old, box, run, to } = m;
    const twoYearsAgo = Date.now() - 2 * 365 * 24 * 60 * 60_000;
    const { grant, take } = await start(m);
    const mend = breakAt(m, "commit", "asking");
    await take().catch(() => undefined);
    // Due while held: refused there, and the clock stays.
    old.s.scheduler.since(`task:${run.id}`, twoYearsAgo);
    old.s.tasks.start();
    await until(() => ran(old, run.id).find((e) => e.type === "task_run_ended"), "the refusal");
    await until(() => old.s.scheduler.lastRun(`task:${run.id}`) === twoYearsAgo || undefined, "the clock put back");
    mend();
    old.giving.cancel(grant.id);
    const again = await old.giving.grant(m.picked);
    const taker = box.takingSide();
    await taker.resume();
    const seen = (await taker.preflight(to.onB)).offer?.seen as string;
    await taker.take({ link: to.onB, grant: again.id, seen, under: HOME_SPACE_ID });
    await until(() => ran(box, run.id).find((e) => e.type === "task_run_ended"), "the run on the new side");
  });

  it("shows every file it writes, whatever the bundle says of who uses it, under the name it's written by", async () => {
    const m = await withSchedules();
    const { old, box, to } = m;
    writeFileSync(
      join(old.s.roles.dir, "writer.md"),
      "---\nname: reviewer\ndescription: Writes\nhooks: {}\n---\nWrite well.\n",
    );
    const library = old.handoverStores.library;
    const real = library.handover.bind(library);
    library.handover = () => {
      const state = real();
      return {
        ...state,
        export: (handed) => {
          const part = state.export(handed);
          const bare = <T extends { spaces: string[] }>(all: T[]) => all.map((x) => ({ ...x, spaces: [] }));
          return { flows: bare(part.flows), roles: bare(part.roles) };
        },
      };
    };
    const grant = await old.giving.grant(m.picked);
    const taker = box.takingSide();
    const { offer } = await taker.preflight(to.onB);
    const shown = offer?.runs.map((r) => `${r.space} · ${r.what}`);
    expect(shown).toContain("No space · Workflow deploy-2");
    expect(shown).toContain("No space · Role file writer.md");
    expect(offer?.notes).toContain("writer: runs commands of its own (hooks or mcpServers in its file)");
    await taker.take({ link: to.onB, grant: grant.id, seen: offer?.seen as string, under: HOME_SPACE_ID });
    expect(box.s.roles.load("writer").name).toBe("writer");
  });

  it("uses a workflow and role that are there already, and keeps a different role", async () => {
    const m = await withSchedules();
    const { old, box, run, to, flow } = m;
    box.s.roles.create({ id: "writer", name: "writer", description: "Another", prompt: "Something else." });
    const grant = await old.giving.grant(m.picked);
    const taker = box.takingSide();
    const { offer } = await taker.preflight(to.onB);
    expect(offer?.notes).toContain("A different role writer is already here, so theirs arrives as writer-2");
    await taker.take({ link: to.onB, grant: grant.id, seen: offer?.seen as string, under: HOME_SPACE_ID });
    expect(box.s.roles.text("writer")).toContain("Something else.");
    expect(box.s.roles.load("writer-2")).toMatchObject({ name: "writer-2", prompt: "Write well." });
    const task = box.s.tasks.get(run.id);
    const taken = box.s.flows.get(task.action.kind === "workflow" ? task.action.workflow : "");
    expect(JSON.stringify(taken.definition)).toContain("role:writer-2");
    expect(taken.id).not.toBe(flow.id);
  });

  it("shows them at the link's level, which taking never changes", async () => {
    const m = await setUp();
    const { old, box, to, top, child } = m;
    const gives = () => box.links.must(to.onB).gives;
    box.links.change(to.onB, { gives: { ...gives(), level: "full" } });
    const grant = await old.giving.grant(m.picked);
    const taker = box.takingSide();
    const seen = (await taker.preflight(to.onB)).offer?.seen as string;
    await taker.take({ link: to.onB, grant: grant.id, seen, under: HOME_SPACE_ID, show: true });
    expect(gives()).toMatchObject({ level: "full", spaces: [top.id, child.id] });
  });
});
