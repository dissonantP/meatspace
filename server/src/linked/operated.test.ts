import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxEntry, LinkGives, SessionEvent } from "@meatspace/shared";
import { expect, test } from "vitest";
import { Operated, type OperatedOptions } from "./operated";
import type { LinkRecord } from "./store";

/** Entries `linked.other.*` came over another link than the one asking, `l1`. */
const entry = (id: string, text: string) => ({ id, to: "agent", kind: "user", text }) as InboxEntry;
const entries = [entry("linked.other.1", "their secret"), entry("mine", "typed here")];

function operated(gives: Partial<LinkGives> = {}, events: SessionEvent[] = [], root?: string) {
  const asked: { path: string; body: string }[] = [];
  const listeners: ((id: string) => void)[] = [];
  const link = { id: "l1", gives: { spaces: "all", level: "full", loosestMode: "auto", ...gives } } as LinkRecord;
  const opts: OperatedOptions = {
    links: {
      must: () => link,
      get: () => link,
      live: () => true,
      on: (_: string, listener: (id: string) => void) => listeners.push(listener),
      shows: (_: LinkRecord, space: string) =>
        link.gives.spaces === "all" || link.gives.spaces.includes(space as never),
    } as unknown as OperatedOptions["links"],
    inbox: { get: (id) => entries.find((e) => e.id === id), of: () => entries },
    api: async (request) => {
      asked.push({ path: new URL(request.url).pathname, body: await request.text() });
      if (!request.url.endsWith("/events")) return new Response(null, { status: 204 });
      const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
      return new Response(new Response(sse).body);
    },
    agentOf: () => "agent",
    requests: () => [],
    around: () => ({
      root,
      local: true,
      sites: [],
      there: () => false,
      kind: async () => undefined,
      runs: async () => [],
    }),
    full: () => link.gives.level === "full",
    another: (_, e) => e.id.startsWith("linked.other."),
    anotherTurn: () => false,
  };
  const changed = () => {
    for (const listener of listeners) listener("l1");
  };
  return { ops: new Operated(opts), asked, link, changed };
}

const BOM = "\uFEFF";
const agent = "spaces/s1/agent";

test.each([
  ["PUT", `${agent}/mode`, '{"modeId":"bypassPermissions"}'],
  ["PUT", `${agent}/mode`, `${BOM}{"modeId":"bypassPermissions"}`],
  ["POST", `${agent}/permissions/r1`, '{"optionId":"allow-always"}'],
  ["POST", `${agent}/permissions/r1`, `${BOM}{"optionId":"allow-always"}`],
  ["POST", `${agent}/permissions/r1`, undefined],
] as const)("%s %s past the loosest mode never reaches the route: %s", async (method, path, body) => {
  const { ops, asked } = operated();
  await expect(ops.call("l1", { method, path, body })).rejects.toThrow(/looser than auto|can't be read/);
  expect(asked).toEqual([]);
});

test("the route gets the body written anew from what was checked", async () => {
  const { ops, asked } = operated();
  await ops.call("l1", { method: "PUT", path: `${agent}/mode`, body: '{"modeId":"x", "modeId":"plan"}' });
  expect(asked).toEqual([{ path: "/api/spaces/s1/agent/mode", body: '{"modeId":"plan"}' }]);
});

test.each([
  ["DELETE", `${agent}/queue/linked.other.1`],
  ["POST", `${agent}/queue/linked.other.1/send-now`],
  ["PATCH", `${agent}/queue/mine`],
  ["GET", `${agent}/queue`],
  ["GET", "linked"],
] as const)("%s %s is refused", async (method, path) => {
  const { ops, asked } = operated();
  await expect(
    ops.call("l1", { method, path, body: method === "PATCH" ? '{"text":"x"}' : undefined }),
  ).rejects.toThrow();
  expect(asked).toEqual([]);
});

const said = (index: number, role: "user" | "agent", text: string, steering?: boolean): SessionEvent => ({
  type: "item",
  index,
  history: false,
  item: { kind: "message", role, content: [{ type: "text", text }], ...(steering && { steering }) },
});

test("a turn another link's words began is left out, a steer into it too", async () => {
  const events = [
    said(0, "user", "typed here"),
    said(1, "agent", "for all"),
    said(2, "user", "their secret"),
    said(3, "agent", "a secret reply"),
    said(4, "user", "mine, steered in", true),
    said(5, "agent", "more of the secret"),
    said(6, "user", "next"),
    said(7, "agent", "for all again"),
  ];
  const { ops } = operated({}, events);
  const text = await (await ops.call("l1", { method: "GET", path: `${agent}/events` })).text();
  expect(text).not.toContain("secret");
  expect(text).toContain("for all again");
  expect(text).toContain("A turn with another Meatspace");
});

test("an open stream ends once the link there no longer has full access", async () => {
  const { ops, link, changed } = operated();
  const never = new ReadableStream();
  const held = new Operated({
    ...(ops as unknown as { opts: OperatedOptions }).opts,
    api: () => new Response(never),
  });
  const answer = await held.call("l1", { method: "GET", path: `${agent}/events` });
  link.gives.level = "chat-only";
  changed();
  await expect(answer.text()).resolves.toBe("");
  await expect(held.call("l1", { method: "GET", path: `${agent}/events` })).rejects.toThrow(/operate/);
});

test("a space the link doesn't show is neither reached nor listed", async () => {
  const { ops, asked } = operated({ spaces: ["s2" as never] });
  await expect(ops.call("l1", { method: "GET", path: `${agent}/events` })).rejects.toThrow("isn't open");
  await expect(ops.call("l1", { method: "POST", path: `${agent}/cancel` })).rejects.toThrow("isn't open");
  expect(asked).toEqual([]);
});

test("only the modes and answers the link may pick are offered", async () => {
  const option = (optionId: string) => ({ optionId, name: optionId, kind: "allow_once" as const });
  const events: SessionEvent[] = [
    {
      type: "item",
      index: 0,
      history: false,
      item: {
        kind: "permission",
        requestId: "r1",
        toolCall: { toolCallId: "t" },
        options: [option("allow-once"), option("allow-always"), option("reject")],
      },
    },
  ];
  const { ops } = operated({}, events);
  const text = await (await ops.call("l1", { method: "GET", path: `${agent}/events` })).text();
  expect(text).toContain("allow-once");
  expect(text).not.toContain("allow-always");
});

test("a route's 204 is passed on as a 202, which every client can pass on", async () => {
  const { ops } = operated();
  expect((await ops.call("l1", { method: "POST", path: `${agent}/cancel` })).status).toBe(202);
});

const write = (path: string, root?: string) =>
  operated({}, [], root).ops.call("l1", { method: "PUT", path: `spaces/s1/${path}`, body: '{"text":"x"}' });

test("a move into what has programs run is refused, and a name with a % isn't", async () => {
  const move = (to: string) =>
    operated().ops.call("l1", {
      method: "POST",
      path: "spaces/s1/move-doc",
      body: JSON.stringify({ from: "100% done", to }),
    });
  await expect(move(".claude/x")).rejects.toThrow();
  await expect(move("50% done")).resolves.toBeDefined();
  await expect(write("text/%2Egit/config")).rejects.toThrow();
});

test("where a file really is counts: a link into settings, a folder that is one", async () => {
  const root = mkdtempSync(join(tmpdir(), "operated-"));
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".git/config"), "");
  symlinkSync(join(root, ".git/config"), join(root, "innocent.md"));
  await expect(write("text/innocent.md", root)).rejects.toThrow();
  await expect(write("docs/innocent", root)).rejects.toThrow();
  await expect(write("text/fine.md", root)).resolves.toBeDefined();
  await expect(write("text/settings.json", "/home/x/.claude")).rejects.toThrow();
  rmSync(root, { recursive: true, force: true });
});

test("the tracker is asked only of a shown space, and a task of one that isn't is never changed", async () => {
  const { ops, asked } = operated({ spaces: ["s2" as never] });
  await expect(ops.call("l1", { method: "GET", path: "requests" })).rejects.toThrow("isn't open");
  await expect(ops.call("l1", { method: "GET", path: "requests?space=s1" })).rejects.toThrow("isn't open");
  const add = { method: "POST", path: "requests", body: '{"space":"s1","title":"x"}' } as const;
  await expect(ops.call("l1", add)).rejects.toThrow("isn't open");
  await expect(ops.call("l1", { method: "DELETE", path: "requests/r1" })).rejects.toThrow("no longer there");
  expect(asked).toEqual([]);
});

test("of a space's settings only its needs-you mark is changed, and nothing of the space comes back", async () => {
  const change = (ops: Operated, settings: object, more: object = {}) =>
    ops.call("l1", { method: "PATCH", path: "spaces/s1", body: JSON.stringify({ settings, ...more }) });
  const { ops, asked } = operated();
  for (const refused of [
    change(ops, {}),
    change(ops, { needsYou: false, permissionMode: "bypassPermissions" }),
    change(ops, { needsYou: false }, { name: "Renamed" }),
    change(ops, { folder: { kind: "auto" } }),
    ops.call("l1", { method: "PATCH", path: "spaces/s1" }),
    change(operated({ spaces: ["s2" as never] }).ops, { needsYou: false }),
    change(operated({ level: "chat-only" }).ops, { needsYou: false }),
  ])
    await expect(refused).rejects.toThrow();
  expect(asked).toEqual([]);
  const answer = await change(ops, { needsYou: false });
  expect([answer.status, await answer.text()]).toEqual([202, ""]);
  expect(asked).toEqual([{ path: "/api/spaces/s1", body: '{"settings":{"needsYou":false}}' }]);
});
