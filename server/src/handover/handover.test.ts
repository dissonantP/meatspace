import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME_SPACE_ID } from "@meatspace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { ActivityLog } from "../activity/log";
import { Registry } from "../agents/registry";
import { Closures } from "../chain/closures";
import { InboxStore } from "../chain/inbox";
import { SpaceDescriptions } from "../chain/space-descriptions";
import { SpaceSummaries } from "../chain/space-summaries";
import { Subscriptions } from "../chain/subscriptions";
import { FlowUses } from "../flows/uses";
import { NotificationStore } from "../notify/store";
import { RequestStore } from "../requests/store";
import { NeedsYou } from "../spaces/needs-you";
import { PinsSetting } from "../spaces/pins";
import { SpaceStore } from "../spaces/store";
import { SpaceUpdates } from "../spaces/updates";
import { Tasks } from "../tasks/tasks";
import { type Arrival, arrivingOrigin, type Handed, type SpaceState } from "./state";
import { unlimitedNotes } from "./taking";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const AT = "2026-01-01T00:00:00.000Z";
const agents = { on: () => () => {}, get: () => undefined, list: () => [] };

/** One made-up Meatspace's stores, read from its folder. */
function open(dir: string, lastReply?: (spaceId: string) => string | undefined) {
  const spaces = new SpaceStore(dir, () => ({}));
  const activity = new ActivityLog(dir);
  const scheduler = { set: () => {}, remove: () => {}, since: () => {}, lastRun: () => undefined };
  const inbox = new InboxStore(dir);
  return {
    dir,
    spaces,
    activity,
    inbox,
    sessions: new Registry(dir),
    requests: new RequestStore(dir),
    tasks: new Tasks({ dataDir: dir, activity, scheduler: { ...scheduler, due: () => undefined }, spaces } as never),
    subscriptions: new Subscriptions({
      dataDir: dir,
      agents,
      scheduler,
      briefings: { snapshot: () => ({ pos: activity.last(), at: AT }), prune: () => {} },
    } as never),
    updates: new SpaceUpdates(dir, spaces, agents as never),
    uses: new FlowUses(dir),
    follows: new FlowUses(dir, "flow-follows.json"),
    closures: new Closures(dir),
    descriptions: new SpaceDescriptions({ dataDir: dir } as never),
    summaries: new SpaceSummaries({ dataDir: dir, activity, spaces } as never),
    senders: new NotificationStore(dir),
    chats: { handover: () => new NotificationStore(dir).chatsHandover() },
    needsYou: new NeedsYou(dir, spaces, agents as never, undefined, lastReply),
    pins: new PinsSetting(dir),
  };
}
type Meatspace = ReturnType<typeof open>;

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "handover-"));
  dirs.push(dir);
  return dir;
};

// biome-ignore lint/suspicious/noExplicitAny: each store's part is its own shape.
const states = (m: Meatspace): [string, SpaceState<any>][] =>
  (
    [
      "spaces",
      "sessions",
      "activity",
      "inbox",
      "requests",
      "tasks",
      "subscriptions",
      "updates",
      "uses",
      "follows",
      "closures",
      "descriptions",
      "summaries",
      "senders",
      "needsYou",
      "pins",
    ] as const
  ).map((name) => [name, m[name].handover()]);

/** A space with a subspace to hand over, and one that stays, with something of each in every store. */
function madeUp() {
  const m = open(temp());
  const moved = m.spaces.create({ parentId: HOME_SPACE_ID, name: "Moved", settings: { host: "box" } });
  const child = m.spaces.create({ parentId: moved.id, name: "Child", createdBy: moved.id });
  const stays = m.spaces.create({ parentId: HOME_SPACE_ID, name: "Stays" });
  const handed: Handed = {
    spaces: new Set([moved.id, child.id]),
    sessions: new Set(["s-moved", "s-child"]),
    logs: new Set(["s-moved", "s-child", "task-t1"]),
  };
  for (const [id, space] of [
    ["s-moved", moved],
    ["s-child", child],
    ["s-stays", stays],
  ] as const) {
    m.sessions.add({ id, cwd: "/work", title: id, createdAt: AT, spaceId: space.id, host: "box", mode: "auto" });
    m.activity.record(id, { type: "session_created", cwd: "/work", spaceId: space.id, host: "box" });
    m.activity.record(id, { type: "prompt", text: `for ${id}` });
    m.updates.handover().import([space.id], { spaces: new Set([space.id]) } as unknown as Arrival);
    m.uses.add(space.id, "flow");
    m.follows.add(space.id, "followed");
    m.requests.add({ id: space.id, name: space.name }, `do ${id}`, {});
    m.requests.space(space.id).title = id;
  }
  m.requests.save();
  const from = (to: string, from: string | null, fromSpace?: string) =>
    m.inbox.add({ to, from, fromSpace, kind: "message", text: "hi", origin: { by: "agent", at: "here" } });
  from("s-moved", "s-child", child.id);
  from("s-moved", "s-stays", stays.id);
  from("s-stays", "s-moved", moved.id);
  const task = (id: string, spaceId: string) => ({
    id,
    name: id,
    spaceId,
    schedule: "0 9 * * *",
    action: { kind: "prompt" as const, text: "go" },
    enabled: true,
    showInWhatsNew: true,
    createdAt: AT,
  });
  for (const t of [task("t1", moved.id), task("t2", stays.id)])
    m.tasks.handover().import([t], {
      spaces: new Set([t.spaceId]),
      origin: (o: string | undefined) => o,
      words: (text: string) => text,
    } as unknown as Arrival);
  m.activity.record("task-t1", { type: "task_run_ended", outcome: "ok" });
  const sub = (id: string, watcher: string, spaceId: string) => ({
    id,
    watcher,
    scope: { kind: "space" as const, spaceId },
    delivery: { mode: "next_prompt" as const },
    createdAt: AT,
  });
  m.subscriptions.handover().import([sub("in", "s-moved", child.id), sub("across", "s-moved", stays.id)], {
    spaces: new Set([moved.id, child.id]),
    sessions: new Set(["s-moved"]),
  } as unknown as Arrival);
  const described = Object.fromEntries([moved, stays].map((s) => [s.id, { text: s.name, hosts: [] }]));
  m.descriptions
    .handover()
    .import(described, { spaces: new Set([moved.id, stays.id]), origin: () => undefined } as never);
  m.needsYou.handover().import({ [moved.id]: { asked: "?", said: [], turns: [], checks: [] } }, {
    spaces: new Set([moved.id]),
  } as unknown as Arrival);
  m.pins.handover().import([{ space: moved.id, tab: "chat" }], { spaces: new Set([moved.id]) } as unknown as Arrival);
  m.senders.change({ senders: [moved.id, stays.id] });
  const at = new Date().toISOString();
  for (const space of [moved, stays]) m.summaries.markSeen(space.id, { pos: m.activity.last(), at });
  // Logged after the user looked, so not seen.
  while (Date.now() <= Date.parse(at)) {}
  m.activity.record("s-child", { type: "prompt", text: "later" });
  return { m, handed, moved, child, stays };
}

function arrival(handed: Handed): Arrival {
  return {
    ...handed,
    under: HOME_SPACE_ID,
    from: "old",
    origin: arrivingOrigin(handed.spaces, "old"),
    mode: () => "default",
    folder: (path) => path,
    gone: () => false,
    lost: new Set(),
    workflow: (id) => id,
    role: (id) => id,
    words: (text) => text,
  };
}

/** Takes every store's part from `from` to `to`, as it goes over: as text, checked on arrival. */
function handOver(from: Meatspace, to: Meatspace, handed: Handed) {
  const parts = states(from).map(([name, s]) => [name, JSON.stringify(s.export(handed))] as const);
  const taking = new Map(states(to));
  for (const [name, text] of parts) {
    const state = taking.get(name) as SpaceState<unknown>;
    state.import(state.schema.parse(JSON.parse(text)), arrival(handed));
  }
}

/** Every file in a Meatspace's folder, with its text. */
const files = (dir: string): [string, string][] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => [f.name, readFileSync(join(f.parentPath, f.name), "utf8")]);

describe("handing spaces over", () => {
  it("takes what every store has of them, and nothing of those that stay", () => {
    const { m, handed, moved, child, stays } = madeUp();
    const to = open(temp());
    handOver(m, to, handed);
    const after = open(to.dir);

    expect(after.spaces.get(moved.id)).toMatchObject({ name: "Moved", parentId: HOME_SPACE_ID });
    expect(after.spaces.get(moved.id).settings.host).toBeUndefined();
    expect(after.spaces.get(child.id)).toMatchObject({ parentId: moved.id, createdBy: moved.id });
    expect(after.spaces.has(stays.id)).toBe(false);
    expect(after.sessions.list().map((r) => [r.id, r.host, r.mode])).toEqual([
      ["s-moved", undefined, "default"],
      ["s-child", undefined, "default"],
    ]);
    for (const id of handed.logs) {
      const events = m.activity.events(id).map(({ pos: _, ...e }) => e);
      expect(after.activity.events(id).map(({ pos: _, ...e }) => e)).toEqual(
        events.map((e) => (e.type === "session_created" ? { ...e, host: undefined } : e)),
      );
    }
    expect(after.activity.has("s-stays")).toBe(false);
    expect(after.inbox.of("s-moved").map((e) => e.origin?.at)).toEqual(["here", "~link.old"]);
    expect(after.inbox.of("s-stays")).toEqual([]);
    expect(after.requests.data.requests.map((r) => r.title)).toEqual(["do s-moved", "do s-child"]);
    expect(after.tasks.list().map((t) => [t.id, t.enabled])).toEqual([["t1", true]]);
    expect(after.subscriptions.list().map((s) => s.id)).toContain("in");
    expect(after.subscriptions.list().map((s) => s.id)).not.toContain("across");
    expect(after.updates.has(moved.id)).toBe(true);
    expect(after.uses.of(child.id)).toEqual(["flow"]);
    expect(after.pins.get()).toEqual([{ space: moved.id, tab: "chat" }]);
    expect(after.senders.settings().senders).toEqual([moved.id]);
    // Seen there is seen here: the position is that of the last line that came, up to when it was looked at.
    const bookmarks = JSON.parse(readFileSync(join(to.dir, "space-summaries.json"), "utf8"));
    expect(Object.keys(bookmarks)).toEqual([moved.id]);
    expect(bookmarks[moved.id].cursor.pos).toBe(after.activity.last() - 1);
    // Nothing anywhere names the space or the agent that stayed, but for who sent a message.
    for (const [name, text] of files(to.dir)) {
      if (name === "inbox.json") continue;
      expect([name, text.includes(stays.id), text.includes("s-stays")]).toEqual([name, false, false]);
    }
  });

  it("changes nothing when the same is taken again", () => {
    const { m, handed } = madeUp();
    const to = open(temp());
    handOver(m, to, handed);
    const before = files(to.dir);
    handOver(m, to, handed);
    expect(files(to.dir)).toEqual(before);
  });

  it("leaves no file naming them where they were dropped, and the rest as it was", () => {
    const { m, handed, moved, stays } = madeUp();
    for (const [, state] of states(m)) state.drop(handed);
    const gone = [...handed.spaces, ...handed.sessions];
    for (const [name, text] of files(m.dir)) {
      // The one kept message that stays behind was sent by a handed agent.
      if (name === "inbox.json") continue;
      expect([name, gone.filter((id) => text.includes(id))]).toEqual([name, []]);
    }
    const after = open(m.dir);
    expect(after.spaces.has(moved.id)).toBe(false);
    expect(after.spaces.get(stays.id).name).toBe("Stays");
    expect(after.inbox.of("s-stays")).toHaveLength(1);
    expect(after.activity.events("s-stays")).toHaveLength(2);
    expect(after.tasks.list().map((t) => t.id)).toEqual(["t2"]);
  });
});

describe("what a part can't do", () => {
  it("is taken for the user's, or start work", () => {
    const { m, handed, moved } = madeUp();
    m.inbox.add({ to: "s-moved", from: null, kind: "user", text: "do it", origin: { by: "user", at: "here" } });
    m.inbox.add({ to: "s-child", from: null, kind: "task", text: "run", origin: { by: "meatspace", at: "here" } });
    for (const forged of [{ from: null }, { from: "s-stays", fromSpace: moved.id }])
      m.inbox.add({ to: "s-moved", ...forged, kind: "message", text: "x", origin: { by: "agent", at: "here" } });
    m.inbox.add({
      to: "s-moved",
      from: "s-child",
      fromSpace: [...handed.spaces][1],
      kind: "linked",
      text: "y",
      origin: { by: "agent", at: "here" },
    });
    Object.assign(m.requests.add({ id: moved.id, name: "Moved" }, "mine", { byUser: true, wanted: true }), {});
    m.requests.save();
    const to = open(temp());
    handOver(m, to, handed);
    for (const e of to.inbox.of("s-moved").filter((e) => e.text === "x")) {
      expect([e.kind, e.from, e.origin?.at]).toEqual(["linked", null, "~link.old"]);
    }
    expect(to.inbox.of("s-moved").find((e) => e.text === "y")).toMatchObject({ person: true, from: null });
    const waiting = to.inbox.of("s-moved").find((e) => e.text === "do it");
    expect(waiting).toMatchObject({ kind: "linked", person: true, origin: { by: "user", at: "~link.old.user" } });
    expect(to.inbox.of("s-child").at(-1)).toMatchObject({ kind: "linked", person: true });
    const request = to.requests.data.requests.find((r) => r.title === "mine");
    expect([request?.host, request?.byUser, request?.wanted]).toEqual(["~link.old.user", undefined, undefined]);
    // Stopped, so Meatspace starts no agent on it by itself (requests/standing.ts).
    expect(to.requests.data.requests.every((r) => r.stopped)).toBe(true);
  });

  it("lose what a marked space needs the user for when run again after a restart", () => {
    const { m, handed, moved } = madeUp();
    // As Meatspace marks it itself, which leaves what was asked as it is.
    m.spaces.markNeedsYou(moved.id, true);
    const to = open(temp());
    const spaces = to.spaces.handover();
    spaces.import(spaces.schema.parse(m.spaces.handover().export(handed)), arrival(handed));
    const restarted = open(to.dir, () => "Done. I also tidied the notes.");
    handOver(m, restarted, handed);
    expect(restarted.needsYou.handover().export(handed)[moved.id]?.asked).toBe("?");
  });

  it("replace what's here", () => {
    const { m, handed, moved } = madeUp();
    const to = open(temp());
    handOver(m, to, handed);
    const [entry] = to.inbox.of("s-moved");
    to.inbox.delivered(entry?.id ?? "");
    to.sessions.update("s-moved", { mode: "acceptEdits" });
    to.spaces.change(moved.id, { name: "Renamed" });
    handOver(m, to, handed);
    expect(to.inbox.of("s-moved")[0]?.deliveredAt).toBeDefined();
    expect(to.sessions.get("s-moved")?.mode).toBe("acceptEdits");
    expect(to.spaces.get(moved.id).name).toBe("Renamed");
  });

  it("choose a folder Meatspace may remove", () => {
    const { m, handed, moved } = madeUp();
    m.spaces.setFolder(moved.id, { kind: "new-repo", path: "/made" });
    const to = open(temp());
    handOver(m, to, handed);
    expect(to.spaces.get(moved.id).settings.folder).toEqual({ kind: "existing", path: "/made" });
  });

  it("leave the log's positions to be used again where it was dropped", () => {
    const { m, handed } = madeUp();
    const last = m.activity.last();
    for (const [, state] of states(m)) state.drop(handed);
    expect(open(m.dir).activity.last()).toBe(last);
  });
});

describe("where handed words came from", () => {
  const origin = arrivingOrigin(new Set(["a"]), "old");
  it("is here only for a handed space's", () => {
    expect([origin(undefined, "a"), origin("box/a", "b")]).toEqual([undefined, undefined]);
  });
  it("is otherwise the old Meatspace, also when it's missing or unknown", () => {
    for (const [kept, space] of [
      [undefined, "b"],
      [undefined, undefined],
    ])
      expect(origin(kept, space)).toBe("~link.old");
    for (const kept of ["box", "box/b", "~link.x"]) expect(origin(kept, "a")).toBe("~link.old.limited");
  });
  it("is here for the words of the machine the spaces are on, kept before they named the space", () => {
    const onBox = arrivingOrigin(new Set(["a"]), "old", "box");
    expect([onBox("box", "a"), onBox(undefined, "a")]).toEqual([undefined, undefined]);
    for (const [kept, space] of [
      ["box", "b"],
      ["box", undefined],
      ["box/b", "a"],
      ["hub", "a"],
    ])
      expect(onBox(kept, space)).toBe("~link.old.limited");
  });
});

it("says in one line for each level which spaces it no longer limits, with names while they're few", () => {
  const held = (n: number, level: "chat-only" | "isolated") =>
    Array.from({ length: n }, (_, i) => ({ space: `${level}${i}`, level }));
  expect(unlimitedNotes([...held(90, "chat-only"), ...held(2, "isolated")], (id) => id)).toEqual([
    "90 spaces: no longer limited to Chat only toward other spaces",
    "isolated0, isolated1: no longer limited to Isolated toward other spaces",
  ]);
});
