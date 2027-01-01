import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MachineInfo, SharedItem, UpdateInfo } from "@meatspace/shared";
import { expect, test } from "vitest";
import type { Facts, MachineFacts } from "./facts";
import { Overview } from "./overview";

const facts = (part: Partial<Facts> = {}): Facts => ({
  here: "local",
  machines: [],
  items: [],
  left: [],
  usedClis: new Set(["claude"]),
  waiting: [],
  environments: [],
  brokenRoles: [],
  plainHosts: [],
  now: Date.parse("2030-01-01T00:00:00Z"),
  ...part,
});

const item = (type: SharedItem["type"], name: string, more: Partial<SharedItem> = {}): SharedItem => ({
  id: `${type}:${name}`,
  type,
  name,
  off: [],
  own: [],
  ...more,
});

const machine = (info: Partial<MachineInfo> = {}, more: Partial<MachineFacts> = {}): MachineFacts => ({
  info: {
    name: "box",
    connected: true,
    sharedInstructions: true,
    sharedCode: true,
    claudeAccounts: true,
    writes: true,
    ...info,
  },
  release: 19,
  updatable: true,
  ownAccount: false,
  sent: new Set(),
  ...more,
});

const overview = (given: Facts, kept: string[] = []) => {
  const dir = mkdtempSync(join(tmpdir(), "overview-"));
  return new Overview(
    dir,
    async () => given,
    (id, name) => void kept.push(`${id} ${name}`),
  );
};
const needs = async (part: Partial<Facts>) => (await overview(facts(part)).list()).needs;
const ids = async (part: Partial<Facts>) => (await needs(part)).map((n) => n.id);

test("nothing needs the user on an ordinary day", async () => {
  const list = await overview(facts({ machines: [machine()], items: [item("styles", "brief")] })).list();
  expect(list.needs).toEqual([]);
  expect(list.working).toContainEqual({ label: "Machines", detail: "1 of 1 connected", ok: true });
});

test("a newer client that blocks nothing isn't brought up", async () => {
  const machines = [machine({ updateAvailable: true }, { release: 18 })];
  expect(await ids({ machines, items: [item("styles", "brief")] })).toEqual([]);
});

test("a client too old for what it's to get says what can't be done", async () => {
  const machines = [machine({ updateAvailable: true }, { release: 15 })];
  const [need] = await needs({ machines, items: [item("styles", "brief")] });
  expect(need?.title).toBe("The Meatspace client on box is out of date");
  expect(need?.detail).toContain("Your output styles can't be copied to box until the client is updated.");
  expect(need?.actions).toEqual([{ do: "update", again: false, account: false }]);
  // Unticked, it isn't wanted there.
  expect(await ids({ machines, items: [item("styles", "brief", { off: ["box"] })] })).toEqual([]);
});

test("asleep, offline and hosts without the client are never ticked as checked", async () => {
  const machines = [machine({ connected: false, asleep: true }), machine({ name: "far", connected: false })];
  const [line] = (await overview(facts({ machines, plainHosts: [{ name: "old", connected: false }] })).list()).working;
  expect(line).toEqual({
    label: "Machines",
    detail: "0 of 3 connected · box asleep · far offline · old not tested",
    ok: false,
  });
});

test("every offline machine is named, however many", async () => {
  const machines = ["a", "b", "c", "d"].map((name) => machine({ name, connected: false }));
  const [line] = (await overview(facts({ machines })).list()).working;
  expect(line?.detail).toBe("0 of 4 connected · a, b, c and d offline");
});

test("a plain SSH machine that stopped or failed is named as such, and isn't ticked", async () => {
  const plainHosts = [
    { name: "up", connected: true },
    { name: "done", connected: false, error: "stopped" },
    { name: "bad", connected: false, error: "no route to host" },
  ];
  const [line] = (await overview(facts({ plainHosts })).list()).working;
  expect(line).toEqual({
    label: "Machines",
    detail: "1 of 3 connected · done stopped · bad failed to connect",
    ok: false,
  });
});

test("a machine's own files are one line, and keeping them stops those items being sent", async () => {
  const shared = {
    kept: [
      { path: "output-styles/brief.md", take: true },
      { path: "gone.md", take: false },
    ],
  };
  const machines = [machine({ shared }, { sent: new Set(["output-styles/brief.md"]) })];
  const kept: string[] = [];
  const it = overview(facts({ machines, items: [item("styles", "brief")] }), kept);
  const [need] = (await it.list()).needs;
  expect(need?.title).toBe("box has its own version of the output style “brief”");
  expect(need?.detail).toBe(
    "brief.md differs from yours. Update the client on box to see how. Replacing it with yours keeps a backup on box.",
  );
  expect(need?.actions[0]).toEqual({ do: "use-shared", take: ["output-styles/brief.md"], all: [], shows: false });
  expect(await it.dismiss("own-files:box")).toBe(true);
  expect(kept).toEqual(["styles:brief box"]);
});

test("where only the command there can replace one, every kept file is listed", async () => {
  const shared = {
    kept: [
      { path: "skills/a/run.sh", take: false },
      { path: "CLAUDE.md", take: true },
    ],
  };
  const machines = [machine({ shared }, { sent: new Set(["skills/a/run.sh", "CLAUDE.md"]) })];
  const [need] = await needs({ machines });
  expect(need?.actions[0]).toEqual({
    do: "use-shared",
    take: ["CLAUDE.md"],
    shows: false,
    all: ["skills/a/run.sh", "CLAUDE.md"],
  });
});

test("sharing that's off asks to be turned on, and leaving it off is remembered", async () => {
  const machines = [machine({ sharedInstructions: false, sharedCode: false })];
  const it = overview(facts({ machines, items: [item("styles", "brief"), item("hooks", "guard")] }));
  const [need] = (await it.list()).needs;
  expect(need?.id).toBe("text-off:box");
  expect(need?.actions[0]).toEqual({ do: "turn-on", what: "text" });
  expect(await it.dismiss("text-off:box")).toBe(true);
  expect((await it.list()).needs[0]?.dismissed).toBe(true);
  expect(await it.dismiss("nothing")).toBe(false);
});

test("then hooks and workflows, where there are some", async () => {
  const machines = [machine({ sharedCode: false })];
  expect(await ids({ machines, items: [item("styles", "brief")] })).toEqual([]);
  expect(await ids({ machines, items: [item("hooks", "guard")] })).toEqual(["code-off:box"]);
});

test("only what was seen about logins and notifications", async () => {
  expect(await ids({})).toEqual([]);
  const clis = [
    { id: "claude" as const, status: "not-logged-in" as const },
    { id: "codex" as const, status: "not-logged-in" as const },
  ];
  // Codex that nothing runs isn't missed.
  expect(await ids({ clis })).toEqual(["login:claude:local"]);
  const notifications = {
    notifier: "device" as const,
    events: { blocked: true, crashed: true, updates: true },
    pushover: { userKey: false, appToken: false },
    pushDevices: 0,
    senders: [],
    chats: [],
    sendMode: "some" as const,
  };
  expect(await ids({ notifications })).toEqual(["notifications"]);
  expect(await ids({ notifications: { ...notifications, pushDevices: 1 } })).toEqual([]);
});

test("a sign-in about to end, a failed environment and command, and what can't be read", async () => {
  const account = { id: "a".repeat(32), email: "a@b.c", live: true, signInEnds: "2030-01-03T00:00:00.000Z" };
  expect(
    await ids({
      account,
      environments: [{ name: "e-1", kind: "k", state: "failed", said: "", error: "Create failed", spaces: [] }],
      machines: [machine({ commandFailed: { wake: "no" } })],
      brokenRoles: [{ id: "x", error: "bad" }],
      left: [
        { path: "skills/a/s.md", why: "it can't be read" },
        { path: "skills/a/o", why: "it isn't a shared file" },
      ],
      background: { host: "box", problem: "box is offline" },
    }),
  ).toEqual(["wake:box", "background", "environment:e-1", "role:x", "unreadable:skills/a/s.md", "login-ending:claude"]);
});

test("what waits for review", async () => {
  const items = [item("hooks", "guard", { waiting: "new", hash: "h1" })];
  const [need] = await needs({ items, machines: [machine()] });
  expect(need?.title).toBe("New hook to review: guard");
  expect(need?.version).toBe("h1");
  expect(await ids({ items })).toEqual([]);
});

test("a failed update is news again, though what's lacking hasn't changed", async () => {
  const of = async (info: Partial<MachineInfo>) => (await needs({ machines: [machine(info)] }))[0];
  const out = await of({ connected: false, needs: "update" });
  const running = await of({ connected: false, update: { state: "running" } });
  const failed = await of({ connected: false, needs: "update", update: { state: "failed", said: "no" } });
  expect(running?.actions).toEqual([]);
  expect(failed?.version).not.toBe(out?.version);
});

test("a machine is believed only about files it was sent", async () => {
  const left = [
    { path: "agents/a.md", why: "its frontmatter can't be read" },
    { path: "made up", why: "can't be read" },
  ];
  const machines = [machine({ shared: { left } }, { sent: new Set(["agents/a.md"]) })];
  expect(await ids({ machines })).toEqual(["unreadable:box:agents/a.md"]);
});

test("a newer Meatspace is brought up only once the running one is a week old, and a failed update at once", async () => {
  const update = (date: string, more: Partial<UpdateInfo> = {}): UpdateInfo => ({
    kind: "button",
    check: true,
    running: { commit: "abc1234", date },
    newer: { commit: "def5678", date: "2029-12-31T00:00:00Z" },
    ...more,
  });
  const failed = { state: "failed", step: "Building", startedAt: "2029-12-31T00:00:00Z", error: "no" } as const;
  expect(await ids({ update: update("2029-12-30T00:00:00Z") })).toEqual([]);
  expect(await ids({ update: update("2029-12-20T00:00:00Z") })).toEqual(["update:meatspace"]);
  expect(await ids({ update: update("2029-12-30T00:00:00Z", { run: failed }) })).toEqual(["update:meatspace"]);
  expect(await ids({ update: update("2029-12-20T00:00:00Z", { run: { ...failed, state: "running" } }) })).toEqual([]);
  expect(await ids({ update: update("2029-12-20T00:00:00Z", { kind: "developed" }) })).toEqual([]);
});

test("the files that differ are named, within their item where there's one, and a client that can show them is asked nothing", async () => {
  const kept = ["SKILL.md", "a.md", "ref/b.md", "c.md"].map((name) => ({ path: `skills/news/${name}`, take: true }));
  const sent = new Set(kept.map((k) => k.path));
  const [need] = await needs({ machines: [machine({ showsOwn: true, shared: { kept } }, { sent })] });
  expect(need?.detail).toBe(
    "SKILL.md, a.md and 2 more files differ from yours. Replacing it with yours keeps a backup on box.",
  );
  expect(need?.actions[0]).toMatchObject({ do: "use-shared", shows: true });
});

test("a client that can't show its own files says an update is needed", async () => {
  const shared = { kept: [{ path: "CLAUDE.md", take: true }] };
  const machines = [machine({ updateAvailable: true, shared }, { release: 22, sent: new Set(["CLAUDE.md"]) })];
  const [client] = await needs({ machines });
  expect(client?.detail).toContain("How box's own files differ from yours can't be shown until then.");
});

test("what's broken is listed first, then what waits for an OK, then what isn't set up", async () => {
  const list = await needs({
    machines: [machine({ sharedCode: false, commandFailed: { wake: "no" } })],
    items: [item("hooks", "guard", { waiting: "new", hash: "h1" })],
  });
  expect(list.map((n) => [n.id, n.kind])).toEqual([
    ["wake:box", "broken"],
    ["review:hooks:guard", "review"],
    ["code-off:box", "setup"],
  ]);
});

test("raw errors stand apart from the plain sentence", async () => {
  const [environment, role] = await needs({
    environments: [{ name: "e-1", kind: "k", state: "failed", said: "", error: "exit 1: no", spaces: [] }],
    brokenRoles: [{ id: "x", error: "bad yaml at 3" }],
  });
  expect(environment).toMatchObject({ detail: "It isn't ready to use.", raw: "exit 1: no" });
  expect(role).toMatchObject({ raw: "bad yaml at 3" });
  expect(role?.detail).not.toContain("bad yaml");
  expect(role?.actions).toEqual([{ do: "open", section: "roles", label: "Open role", item: "x" }]);
});

test("a taken item is reviewed from the list, saying where it replaces the user's own", async () => {
  const taken = [
    { id: "styles:brief", type: "styles" as const, name: "brief", waiting: "new" as const, hash: "h", link: "desk" },
  ];
  const [need] = await needs({ taken: [{ ...taken[0]!, replaces: true }] });
  expect(need?.detail).toBe("From desk. Approving replaces your own one here.");
  expect(need?.actions).toEqual([
    {
      do: "review-taken",
      id: "styles:brief",
      type: "styles",
      name: "brief",
      waiting: "new",
      link: "desk",
      replaces: true,
    },
  ]);
  expect((await needs({ taken }))[0]?.detail).toBe("From desk. Nothing here changes until you approve.");
});
