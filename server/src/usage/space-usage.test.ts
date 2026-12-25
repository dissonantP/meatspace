import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { SpaceUsage, TokensUsed, TokenUsage, UsageElsewhere } from "./space-usage";

const line = (id: string, timestamp: string, usage: object) =>
  `${JSON.stringify({ timestamp, message: { id, usage } })}\n`;

/** The usage of a space with the sessions `ids`, all on this machine. */
const usageOf = (ids: string[], ...tokens: ConstructorParameters<typeof TokenUsage>) =>
  new SpaceUsage(() => ids.map((id) => ({ id })), new TokenUsage(...tokens));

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
  const usage = usageOf(["mine"], dir, async () => ({ weekly: { percent: 40, resetsAt: "2026-12-01T00:00:00Z" } }));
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
  const usage = usageOf([], dir, async () => ({}));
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
  const usage = usageOf(["mine"], dir, async () => ({}), {
    dirs: [dir],
    weekly: async () => ({ weekly: { percent: 10, resetsAt: "2026-12-01T00:00:00Z" } }),
    shown: async () => true,
  });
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
  const spaceUsage = usageOf(["s"], dir, async () => ({}));
  expect((await spaceUsage.of("x")).totalWeighted).toBe(200);
  expect((await spaceUsage.of("x")).totalWeighted).toBe(200);
});

const used = (sessions: Record<string, number>, total: number, percent: number, resetsAt: string): TokensUsed => ({
  since: "2026-11-24T00:00:00.000Z",
  sessions,
  total,
  weekly: { percent, resetsAt },
});
const [RESET, OTHER_RESET] = ["2999-12-01T00:00:00Z", "2999-12-03T00:00:00Z"];

test("agents on another machine count too: of the same plan if its week ends together with this one's, else of its own", async () => {
  const sessions = [{ id: "a" }, { id: "b", host: "box" }];
  const share = (there: TokensUsed | undefined) =>
    new SpaceUsage(
      () => sessions,
      { of: async () => used({ a: 100 }, 400, 40, RESET) },
      { all: () => new Map(there && [["box", there]]) },
    ).of("s");
  expect(await share(used({ b: 200 }, 600, 40, "2999-12-01T00:00:00.400Z"))).toMatchObject({
    weighted: 300,
    totalWeighted: 1000,
    percent: 12,
  });
  // 10 of this one's plan, and 20 of its own, which is the one used most.
  expect(await share(used({ b: 200 }, 200, 20, OTHER_RESET))).toMatchObject({ percent: 30, weeklyPercent: 20 });
  // It says nothing about sessions that aren't its own.
  expect((await share(used({ a: 900, x: 900 }, 1800, 40, OTHER_RESET))).weighted).toBe(100);
  expect(await share(undefined)).toMatchObject({ weighted: 100, percent: 10, unknown: ["box"] });
});

test("a machine is asked while an agent there is awake, and what it said holds while it's away, until its week ends", async () => {
  const session = { id: "b", host: "box", state: "asleep" as "asleep" | "idle" };
  let answer: TokensUsed | undefined = used({ b: 1 }, 1, 1, RESET);
  const asked: string[][] = [];
  const elsewhere = new UsageElsewhere(
    () => [session, { id: "a", state: "idle" }],
    async (_, ids) => {
      asked.push(ids);
      if (!answer) throw new Error("away");
      return answer;
    },
  );
  await elsewhere.look();
  await elsewhere.look();
  expect(asked).toEqual([["b"]]);
  session.state = "idle";
  answer = undefined;
  await elsewhere.look();
  expect(asked).toHaveLength(2);
  expect(elsewhere.all().get("box")?.total).toBe(1);
  answer = used({ b: 2 }, 2, 1, "2020-01-01T00:00:00Z");
  await elsewhere.look();
  expect(elsewhere.all().size).toBe(0);
});

test("a machine's figures don't touch a space with no agent there, and absurd ones aren't taken", async () => {
  const all = () => new Map([["box", used({}, 1e15, 40, RESET)]]);
  const usage = new SpaceUsage(() => [{ id: "a" }], { of: async () => used({ a: 100 }, 400, 40, RESET) }, { all });
  expect(await usage.of("s")).toMatchObject({ totalWeighted: 400, percent: 10 });
  for (const odd of [used({}, 1e300, 40, RESET), used({ b: -1 }, 1, 40, RESET), used({}, 1, 1e300, RESET)])
    expect(TokensUsed.safeParse(odd).success).toBe(false);
});
