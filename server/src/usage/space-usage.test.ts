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
