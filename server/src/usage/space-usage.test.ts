import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { SpaceUsage } from "./space-usage";

const line = (id: string, timestamp: string, usage: object) =>
  `${JSON.stringify({ timestamp, message: { id, usage } })}\n`;

test("a space's usage counts its sessions and their subagents, weighted, since the reset, as a share of the weekly percent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "space-usage-"));
  mkdirSync(join(dir, "proj", "mine", "subagents"), { recursive: true });
  const response = (id: string, ts: string) => line(id, ts, { input_tokens: 100, output_tokens: 10 }); // 150
  // The same response twice counts once; the one before the reset doesn't count.
  writeFileSync(
    join(dir, "proj", "mine.jsonl"),
    response("a", "2026-11-26T00:00:00Z") +
      response("a", "2026-11-26T00:00:01Z") +
      response("old", "2026-11-01T00:00:00Z"),
  );
  writeFileSync(join(dir, "proj", "mine", "subagents", "agent-1.jsonl"), response("b", "2026-11-26T01:00:00Z"));
  writeFileSync(
    join(dir, "proj", "other.jsonl"),
    response("c", "2026-11-26T02:00:00Z") + response("d", "2026-11-26T03:00:00Z"),
  );
  const usage = new SpaceUsage(
    dir,
    async () => ({ weekly: { percent: 40, resetsAt: "2026-12-01T00:00:00Z" } }),
    () => ["mine"],
  );
  expect(await usage.of("s")).toEqual({
    since: "2026-11-24T00:00:00.000Z",
    weighted: 300,
    totalWeighted: 600,
    weeklyPercent: 40,
    percent: 20,
  });
});

test("without a weekly limit there are tokens but no percent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "space-usage-"));
  const usage = new SpaceUsage(
    dir,
    async () => ({}),
    () => [],
  );
  const r = await usage.of("s");
  expect(r.weighted).toBe(0);
  expect(r.percent).toBeUndefined();
});

test("with Codex's plan shown, it's Codex's logs, a subagent's counted with its session", async () => {
  const dir = mkdtempSync(join(tmpdir(), "space-usage-codex-"));
  const day = join(dir, "2026", "11", "26");
  mkdirSync(day, { recursive: true });
  const meta = (session_id: string) => `${JSON.stringify({ type: "session_meta", payload: { session_id } })}\n`;
  const count = (total: number, timestamp = "2026-11-26T00:00:00Z") =>
    `${JSON.stringify({
      timestamp,
      type: "event_msg",
      payload: {
        type: "token_count",
        // 100 uncached, 1000 read from the cache and 10 out: 250.
        info: {
          total_token_usage: { total_tokens: total },
          last_token_usage: { input_tokens: 1100, cached_input_tokens: 1000, output_tokens: 10 },
        },
      },
    })}\n`;
  // A repeated count counts once; one from before the reset doesn't.
  writeFileSync(join(day, "rollout-a.jsonl"), meta("mine") + count(1) + count(1) + count(2, "2026-11-01T00:00:00Z"));
  writeFileSync(join(day, "rollout-sub.jsonl"), meta("mine") + count(1));
  writeFileSync(join(day, "rollout-b.jsonl"), meta("other") + count(1) + count(2));
  const usage = new SpaceUsage(
    dir,
    async () => ({}),
    () => ["mine"],
    {
      dirs: [dir],
      weekly: async () => ({ weekly: { percent: 10, resetsAt: "2026-12-01T00:00:00Z" } }),
      shown: async () => true,
    },
  );
  expect(await usage.of("s")).toMatchObject({ weighted: 500, totalWeighted: 1000, percent: 5 });
});

test("a session with a log in two project folders is counted once, on every read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "space-usage-"));
  const usage = { input_tokens: 100 };
  for (const [folder, ids] of [
    ["a", ["m1"]],
    ["b", ["m1", "m2"]],
  ] as const) {
    mkdirSync(join(dir, folder));
    writeFileSync(join(dir, folder, "s.jsonl"), ids.map((id) => line(id, new Date().toISOString(), usage)).join(""));
  }
  const spaceUsage = new SpaceUsage(
    dir,
    async () => ({}),
    () => ["s"],
  );
  expect((await spaceUsage.of("x")).totalWeighted).toBe(200);
  expect((await spaceUsage.of("x")).totalWeighted).toBe(200);
});
