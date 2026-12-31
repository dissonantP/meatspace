import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADD_ACCOUNT_TERMINAL, type Terminal } from "@meatspace/shared";
import { Hono } from "hono";
import { afterAll, expect, test, vi } from "vitest";
import { linkTerminalRoutes } from "../terminals/link-routes";
import { FakeTerminalBackend } from "../terminals/testing/fake";
import type { Links } from "./links";
import { operateRoutes } from "./operate";
import { Operated, type OperatedOptions } from "./operated";
import { LinkTerminals } from "./operated-terminals";
import type { LinkRecord } from "./store";
import { linkedTerminals } from "./terminal-attach";

const dir = mkdtempSync(join(tmpdir(), "link-terminals-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
let files = 0;

/** The side asked: a link showing only S1, in front of the terminal routes a link's call reaches. */
function there() {
  const backend = new FakeTerminalBackend();
  const link = {
    id: "l1",
    gives: { spaces: [S1], level: "full", loosestMode: "auto", terminals: true },
  } as unknown as LinkRecord;
  const listeners: ((id: string) => void)[] = [];
  const links = {
    must: () => link,
    get: () => link,
    live: () => !link.off,
    on: (_: string, listener: (id: string) => void) => listeners.push(listener),
    shows: (_: LinkRecord, space: string) => (link.gives.spaces as string[]).includes(space),
  } as unknown as Links;
  const spawned: unknown[] = [];
  const app = new Hono<{ Variables: { linkUser: string } }>()
    // As requireSession sets who asks.
    .use(async (c, next) => {
      c.set("linkUser", (c.env as { linkUser: string }).linkUser);
      await next();
    })
    .get("/api/terminals", async (c) => c.json(await backend.list()))
    .post("/api/terminals", async (c) => {
      const body = await c.req.json();
      spawned.push(body);
      return c.json(await backend.spawn({ ...body, cwd: dir }), 201);
    })
    .get("/api/terminals/:id", async (c) => {
      const found = await backend.get(c.req.param("id"));
      return found ? c.json(found) : c.json({ error: "no such terminal" }, 404);
    })
    .delete("/api/terminals/:id", async (c) => {
      await backend.kill(c.req.param("id"));
      return c.body(null, 204);
    })
    .route("/api/terminals", linkTerminalRoutes(backend));
  const terminals = new LinkTerminals({
    file: join(dir, `${files++}.json`),
    get: (id) => backend.get(id),
    kill: (id) => backend.kill(id),
  });
  const operated = new Operated({
    links,
    full: () => link.gives.level === "full",
    api: (request: Request, of: string) => app.fetch(request, { linkUser: of }),
    terminals,
  } as unknown as OperatedOptions);
  const change = () => {
    for (const listener of listeners) listener("l1");
  };
  const call = (method: string, path: string, body?: unknown) =>
    operated.call("l1", { method: method as "GET", path, ...(body !== undefined && { body: JSON.stringify(body) }) });
  const shell = (spaceId: string, name?: string) => backend.spawn({ spaceId, name, cwd: dir });
  return { backend, link, change, call, shell, spawned, operated };
}

test("only the terminals of shown spaces are listed or reached, never the one an account is added in", async () => {
  const b = there();
  const shown = await b.shell(S1);
  const other = await b.shell(S2);
  const account = await b.shell(S1, ADD_ACCOUNT_TERMINAL);
  const listed = (await (await b.call("GET", "terminals")).json()) as Terminal[];
  expect(listed.map((t) => t.id)).toEqual([shown.id]);
  for (const id of [other.id, account.id, "nope"])
    for (const [method, path, body] of [
      ["GET", `terminals/${id}`],
      ["GET", `terminals/${id}/output`],
      ["PATCH", `terminals/${id}`, { name: "x" }],
      ["DELETE", `terminals/${id}`],
    ] as const)
      await expect(b.call(method, path, body)).rejects.toThrow("no such terminal");
  await expect(b.call("POST", `terminals/${other.id}/input`, { data: "bHMK" })).rejects.toThrow("isn't open");
  expect(await b.backend.list()).toHaveLength(3);
});

test("a new one is only in a shown space, in the space's folder", async () => {
  const b = there();
  await expect(b.call("POST", "terminals", { spaceId: S2 })).rejects.toThrow("isn't open");
  await expect(b.call("POST", "terminals", { spaceId: S1, name: ADD_ACCOUNT_TERMINAL })).rejects.toThrow();
  const made = await b.call("POST", "terminals", { spaceId: S1, cwd: "/etc", name: "mine" });
  expect(made.status).toBe(201);
  expect(b.spawned).toEqual([{ spaceId: S1, name: "mine" }]);
});

/** A view of one terminal from the other side, over calls of the side asked. */
function view(b: ReturnType<typeof there>, id: string) {
  const others = {
    call: async (_: string, call: Parameters<Operated["call"]>[1], signal?: AbortSignal) => {
      const answer = await b.operated.call("l1", call, signal).catch((e) => new Response(null, { status: e.status }));
      return { answer, name: "there" };
    },
  };
  const links = { get: () => ({}), live: () => true, on: () => undefined } as unknown as Links;
  const seen = { text: "", closed: undefined as boolean | undefined };
  const stream = linkedTerminals(
    others,
    links,
  )("onA").attach(id, {
    onData: (bytes) => {
      seen.text += Buffer.from(bytes).toString();
    },
    onClose: (_, ended) => {
      seen.closed = ended;
    },
  });
  return { stream, seen };
}

test("its output is seen and typing reaches it, large pastes too", async () => {
  const b = there();
  const { id } = await b.shell(S1);
  const { stream, seen } = view(b, id);
  const typed = `echo ${"x".repeat(600_000)}\n`;
  stream.resize(100, 30);
  stream.write(Buffer.from(typed));
  await vi.waitFor(() => expect(seen.text).toBe(`$ ${typed}`));
  expect(await b.backend.get(id)).toMatchObject({ cols: 100, rows: 30 });
  await b.backend.kill(id);
  await vi.waitFor(() => expect(seen.closed).toBe(true));
});

test("a link that no longer allows it ends the view, and the shells opened over it", async () => {
  for (const lower of [
    (link: LinkRecord) => {
      link.gives.level = "chat-only";
    },
    (link: LinkRecord) => {
      link.gives.spaces = [];
    },
    (link: LinkRecord) => {
      link.off = true;
    },
    (link: LinkRecord) => {
      link.gives.terminals = false;
    },
  ]) {
    const b = there();
    const theirs = await b.shell(S1);
    const made = (await (await b.call("POST", "terminals", { spaceId: S1 })).json()) as Terminal;
    const own = view(b, theirs.id);
    await vi.waitFor(() => expect(own.seen.text).toBe("$ "));
    lower(b.link);
    b.change();
    await vi.waitFor(() => expect(own.seen.closed).toBeDefined());
    await vi.waitFor(async () => expect(await b.backend.get(made.id)).toBeNull());
    // The owner's own goes on.
    expect(await b.backend.get(theirs.id)).not.toBeNull();
    await expect(b.call("POST", `terminals/${theirs.id}/input`, { data: "bHMK" })).rejects.toThrow();
  }
});

test("with full access alone, terminals aren't listed, opened, reached or typed into", async () => {
  const b = there();
  b.link.gives.terminals = false;
  const { id } = await b.shell(S1);
  for (const [method, path, body] of [
    ["GET", "terminals"],
    ["POST", "terminals", { spaceId: S1 }],
    ["GET", `terminals/${id}`],
    ["GET", `terminals/${id}/output`],
    ["PATCH", `terminals/${id}`, { name: "x" }],
    ["DELETE", `terminals/${id}`],
    ["POST", `terminals/${id}/input`, { data: "bHMK" }],
    ["POST", `terminals/${id}/size`, { cols: 80, rows: 24 }],
  ] as const)
    await expect(b.call(method, path, body)).rejects.toThrow("doesn't let this one open terminals");
  expect(b.spawned).toEqual([]);
  expect(await b.backend.list()).toHaveLength(1);
});

test("one isn't renamed over a link to the name of the one an account is added in", async () => {
  const b = there();
  const { id } = await b.shell(S1, "mine");
  await expect(b.call("PATCH", `terminals/${id}`, { name: ADD_ACCOUNT_TERMINAL })).rejects.toThrow("name is taken");
  expect(await b.backend.get(id)).toMatchObject({ name: "mine" });
});

/** Counts the attaches still open, and does `then` as one is made. */
function attaches(b: ReturnType<typeof there>, then: () => void = () => undefined) {
  const open = { count: 0 };
  const attach = b.backend.attach.bind(b.backend);
  vi.spyOn(b.backend, "attach").mockImplementation((id, opts) => {
    const stream = attach(id, opts);
    open.count++;
    then();
    const close = () => {
      open.count--;
      stream.close();
    };
    return { write: (bytes) => stream.write(bytes), resize: (cols, rows) => stream.resize(cols, rows), close };
  });
  return open;
}

test.each([
  [
    "the space is no longer shown",
    (link: LinkRecord) => {
      link.gives.spaces = [];
    },
  ],
  [
    "terminals are switched off",
    (link: LinkRecord) => {
      link.gives.terminals = false;
    },
  ],
])("an attach isn't left behind when %s while it's made", async (_, lower) => {
  const b = there();
  const { id } = await b.shell(S1);
  const open = attaches(b, () => lower(b.link));
  await expect(b.call("GET", `terminals/${id}/output`)).rejects.toThrow();
  await vi.waitFor(() => expect(open.count).toBe(0));
});

test("nor when whoever asked for it has already gone", async () => {
  const b = there();
  const { id } = await b.shell(S1);
  const open = attaches(b);
  await b.operated.call("l1", { method: "GET", path: `terminals/${id}/output` }, AbortSignal.abort());
  await vi.waitFor(() => expect(open.count).toBe(0));
  await expect(b.call("POST", `terminals/${id}/input`, { data: "bHMK" })).rejects.toThrow("isn't open");
});

test("the side asking has no route of its own for the stream's calls", async () => {
  const call = vi.fn();
  const routes = operateRoutes({ call, withdrawn: vi.fn(), fresh: vi.fn(), sitesAddress: vi.fn() });
  for (const [method, path] of [
    ["GET", "output"],
    ["POST", "input"],
    ["POST", "size"],
  ] as const)
    expect((await routes.request(`/l1/api/terminals/t1/${path}`, { method })).status).toBe(404);
  expect(call).not.toHaveBeenCalled();
});

test("another terminal that's given the same id later isn't ended", async () => {
  const kill = vi.fn(async () => true);
  const file = join(dir, "reused.json");
  const terminals = new LinkTerminals({ file, get: async () => ({ spaceId: S1, pid: 2 }) as Terminal, kill });
  let allowed = true;
  terminals.start(() => allowed);
  await terminals.add("l1", { id: "t1", spaceId: S1, pid: 1 } as Terminal);
  allowed = false;
  // Read again, as after a restart.
  const again = new LinkTerminals({ file, get: async () => ({ spaceId: S1, pid: 2 }) as Terminal, kill });
  again.start(() => false);
  await again.sweep();
  expect(kill).not.toHaveBeenCalled();
});
