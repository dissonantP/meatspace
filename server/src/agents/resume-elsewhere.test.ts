import { ACTIVITY_VERSION, type ActivityEvent, type ActivityPayload } from "@meatspace/shared";
import { expect, test, vi } from "vitest";
import type { EndedTasks } from "./async-tasks";
import { ResumeElsewhere } from "./resume-elsewhere";

const ran = (taskId: string): ActivityPayload => ({ type: "background_task", taskId, state: "running" });
const prompt: ActivityPayload = { type: "prompt", text: "x" };
const ended: ActivityPayload = { type: "turn_end", stopReason: "end_turn" };

/** Session `s` on `box`, whose log starts with `payloads`. `answers`: what the machine says, one for each question. */
function setup(payloads: ActivityPayload[], ...answers: (() => EndedTasks | Promise<EndedTasks>)[]) {
  const log: ActivityEvent[] = [];
  const add = (...more: ActivityPayload[]) => {
    for (const p of more) {
      const n = log.length + 1;
      log.push({ v: ACTIVITY_VERSION, sessionId: "s", seq: n, pos: n, ts: "", ...p });
    }
  };
  add(...payloads);
  const asked: string[][] = [];
  const resumed: { cutOffTurn: boolean; lost: string[]; ended: string[] }[] = [];
  const elsewhere = new ResumeElsewhere({
    log: () => log,
    ended: async (_id, _host, taskIds) => {
      asked.push(taskIds);
      return (answers.shift() as () => EndedTasks)();
    },
    isAway: (e) => (e as Error).message === "away",
    resume: (_id, cutOffTurn, work) =>
      resumed.push({ cutOffTurn, lost: work.lost.map((t) => t.taskId), ended: work.ended.map((t) => t.taskId) }),
  });
  return { add, asked, resumed, elsewhere };
}
const fails = (message: string) => () => {
  throw new Error(message);
};
const says = (...ids: string[]) => ({ ended: ids, notified: [] });
const settled = () => new Promise((r) => setTimeout(r));

test("a machine that's away is asked once it's back, and what ended there isn't lost", async () => {
  const s = setup([prompt, ran("a"), ran("b")], fails("away"), fails("away"), () => says("a"));
  s.elsewhere.cutOff("s", "box");
  await settled();
  s.elsewhere.again("other");
  expect(s.asked).toHaveLength(1);
  s.elsewhere.again("box");
  await settled();
  expect(s.resumed).toEqual([]);
  s.elsewhere.again("box");
  await settled();
  expect(s.resumed).toEqual([{ cutOffTurn: true, lost: ["b"], ended: ["a"] }]);
  s.elsewhere.again("box");
  await settled();
  expect(s.asked).toHaveLength(3);
});

test("one that can't say, as over SSH or with an older client, has its sessions resumed as if nothing had ended", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const s = setup([prompt, ran("a")], fails("doesn't know that request"));
  s.elsewhere.cutOff("s", "box");
  await settled();
  expect(s.resumed).toEqual([{ cutOffTurn: true, lost: ["a"], ended: [] }]);
  quiet.mockRestore();
});

test("with no background work the machine isn't asked", async () => {
  const s = setup([prompt]);
  s.elsewhere.cutOff("s", "box");
  await settled();
  expect(s.asked).toEqual([]);
  expect(s.resumed).toEqual([{ cutOffTurn: true, lost: [], ended: [] }]);
});

test.each([
  ["a prompt meanwhile: the turn isn't resumed, the lost work is still told", [prompt, ran("new")], ["a"]],
  ["put to sleep meanwhile: nothing is left to tell", [{ type: "session_slept" } as ActivityPayload], []],
])("%s", async (_, meanwhile, lost) => {
  let answer = (_: EndedTasks) => {};
  const s = setup([prompt, ran("a")], () => new Promise((r) => (answer = r)));
  s.elsewhere.cutOff("s", "box");
  await settled();
  s.add(...meanwhile);
  answer(says());
  await settled();
  expect(s.resumed).toEqual([{ cutOffTurn: false, lost, ended: [] }]);
});

test("cut off again while its machine is asked, it's resumed once, by the later log", async () => {
  let first = (_: EndedTasks) => {};
  const s = setup(
    [prompt, ended, ran("a")],
    () => new Promise((r) => (first = r)),
    () => says(),
  );
  s.elsewhere.cutOff("s", "box");
  await settled();
  s.add(prompt, ran("b"));
  s.elsewhere.cutOff("s", "box");
  await settled();
  first(says());
  await settled();
  expect(s.resumed).toEqual([{ cutOffTurn: true, lost: ["a", "b"], ended: [] }]);
});
