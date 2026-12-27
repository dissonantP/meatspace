import { expect, test, vi } from "vitest";
import { SpaceWorkers } from "./workers";

// start_worker mustn't outlast a tool call's timeout when making the folder is slow (task 348).
const setup = (make: () => Promise<{ id: string }>, patience: number) => {
  const sent: { to: string; from: string | null; kind: string; text: string }[] = [];
  const workers = new SpaceWorkers({
    spaces: { withDefaults: (x: unknown) => x, get: () => ({ settings: {} }) },
    folders: { create: make },
    spaceAgents: { start: async () => ({ id: "sess" }) },
    agents: { get: () => ({ spaceId: "parent", host: undefined, modes: undefined }) },
    chain: { isSent: () => false, send: (e: (typeof sent)[number]) => void (e.kind === "message" && sent.push(e)) },
    roles: { load: () => {} },
    across: { notCreate: () => undefined },
    tracker: { requestOf: () => undefined, handOver: () => () => undefined },
    jobs: { cutOff: [], put: () => {}, remove: () => {} },
    working: (run: () => unknown) => run(),
    patience,
  } as never);
  return { workers, sent };
};
const req = { name: "W", brief: "b", folder: { kind: "auto" } } as never;

test("a slow worker answers 'starting' and the caller is messaged when it's ready", async () => {
  let done!: () => void;
  const { workers, sent } = setup(() => new Promise((r) => (done = () => r({ id: "sp" }))), 10);
  expect(await workers.start("caller", req)).toMatchObject({ status: "starting" });
  expect(sent).toEqual([]);
  done();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ to: "caller", from: null, kind: "message" });
  expect(sent[0]?.text).toContain("space sp");
});

test("a slow worker that fails tells the caller why; a fast one answers directly", async () => {
  let fail!: () => void;
  const slow = setup(() => new Promise((_, rej) => (fail = () => rej(new Error("disk full")))), 10);
  expect(await slow.workers.start("caller", req)).toMatchObject({ status: "starting" });
  fail();
  await vi.waitFor(() => expect(slow.sent[0]?.text).toContain("disk full"));

  const fast = setup(async () => ({ id: "sp" }), 1000);
  expect(await fast.workers.start("caller", req)).toMatchObject({ spaceId: "sp", sessionId: "sess" });
  expect(fast.sent).toEqual([]);
});
