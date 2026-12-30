import { describe, expect, it } from "vitest";
import { blocksOf, turnsOf } from "./Chat";

const say = (at: string, text = "Noted.", reply = false): any => ({
  at,
  message: { kind: "message", role: "agent", content: [{ type: "text", text }], reply },
});
const tool = (at: string): any => ({ at, rows: [{ at, item: { kind: "tool_call" } }] });
const report = (at: string, told = false): any => ({
  at,
  rows: [{ at, item: { kind: "inbox", entry: { kind: "report" }, text: "", told } }],
});
const next = (at: string) => report(at, true);
const whole = (at: string, text = "Done."): any => {
  const run = say(at, text, true);
  run.message.whole = true;
  return run;
};
const you = (at: string): any => ({ at, message: { kind: "message", role: "user", content: [] } });

const piece = (p: any): any => p.run?.at ?? p.steps?.map((s: any) => s.at) ?? { in: p.received.parts.map(piece) };
const shape = (runs: any[], collapse = true, working = false) =>
  blocksOf(turnsOf(runs), collapse, working).map((b) => b.parts.map(piece));

describe("blocksOf", () => {
  it("makes a run of one block: a row per message, then only the newest whole reply", () => {
    const runs = [report("1"), whole("2"), next("3"), tool("4"), whole("5"), next("6"), whole("7")];
    expect(shape(runs)).toEqual([[{ in: ["1"] }, { in: ["3", ["4"]] }, { in: ["6"] }, "7"]]);
  });
  it("leaves the update standing under a turn that's silent or runs, and shows what one that failed left", () => {
    expect(shape([report("1"), whole("2"), next("3")])).toEqual([[{ in: ["1"] }, { in: ["3"] }, "2"]]);
    const failed = [report("1"), whole("2"), next("3"), say("4", "API Error", true)];
    expect(shape(failed)).toEqual([[{ in: ["1"] }, { in: ["3"] }, "2", "4"]]);
    expect(shape([...failed, next("5"), whole("6")])).toEqual([[{ in: ["1"] }, { in: ["3"] }, { in: ["5"] }, "6"]]);
  });
  it("never takes away a reply its agent wasn't told it replaces", () => {
    // A turn of the agent's own, after background work, joins the one before it.
    const own = [report("1"), whole("2", "Run this."), tool("3"), say("4", "Built.", true)];
    expect(shape(own)).toEqual([["1", "2", ["3"], "4"]]);
    expect(shape([...own, next("5")])).toEqual([[{ in: ["1", ["3"]] }, { in: ["5"] }, "2", "4"]]);
    // What a later, told turn wrote covers both.
    expect(shape([...own, next("5"), whole("6")])).toEqual([[{ in: ["1", ["3"]] }, { in: ["5"] }, "6"]]);
    // A run only goes on through turns that were told.
    expect(shape([report("1"), whole("2"), report("3"), whole("4")])).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });
  it("leaves the update as it is once you write, and starts the next one fresh", () => {
    const runs = [report("1"), whole("2"), next("3"), whole("4"), you("5"), say("6"), report("7"), whole("8")];
    expect(shape(runs)).toEqual([
      [{ in: ["1"] }, { in: ["3"] }, "4"],
      ["5", "6"],
      ["7", "8"],
    ]);
  });
  it("keeps cards in sight", () => {
    const card = { at: "4", permission: {}, tool: {} } as any;
    const runs = [report("1"), whole("2"), next("3"), card, next("5"), whole("6")];
    expect(shape(runs)).toEqual([[{ in: ["1"] }, { in: ["3"] }, { in: ["5"] }, "4", "6"]]);
  });
  it("folds what was written between steps, leaving the reply", () => {
    const runs = [report("1"), say("2"), tool("3"), say("4"), report("5")];
    expect(shape(runs)).toEqual([["1", ["2", "3"], "4"], ["5"]]);
    expect(shape(runs, false)).toEqual([["1", "2", "3", "4"], ["5"]]);
  });
  it("leaves a question there in sight", () => {
    const runs = [report("1"), say("2", "Shall I?"), tool("3"), say("4")];
    expect(shape(runs)).toEqual([["1", "2", ["3"], "4"]]);
  });
  it("keeps the running turn's current step in the block", () => {
    const runs = [report("1"), tool("2")];
    expect(shape(runs, true, true)).toEqual([["1", "2"]]);
  });
  it("leaves in sight a reply that a turn of the agent's own has followed", () => {
    const runs = [report("1"), say("2", "Worth passing on.", true), tool("3"), say("4")];
    expect(shape(runs)).toEqual([["1", "2", ["3"], "4"]]);
  });
});

describe("what a turn leaves in sight", () => {
  it("shows everything written to you, each where it was, and folds the steps between", () => {
    const runs = [you("1"), say("2"), tool("3"), say("4"), tool("5"), tool("6"), say("7"), tool("8")];
    expect(shape(runs)).toEqual([["1", "2", ["3"], "4", ["5", "6"], "7", ["8"]]]);
  });
  it("moves nothing you could see when the turn ends", () => {
    const runs = [you("1"), say("2"), tool("3"), say("4"), tool("5"), say("6")];
    expect(shape(runs, true, true)).toEqual(shape(runs));
  });
});

describe("the answer", () => {
  const answers = (runs: any[], running = false) =>
    blocksOf(turnsOf(runs), true, running).flatMap((b) => b.parts.filter((p) => p.answer).map((p) => p.at));
  const steered: any = { at: "3", message: { kind: "message", role: "user", content: [], steering: true } };

  it("is the last thing written to you in each ended turn, even with steps after it", () => {
    expect(answers([you("1"), say("2"), say("3"), tool("4"), you("5"), say("6"), say("7")])).toEqual(["3", "7"]);
  });
  it("is nothing while the turn runs, or in a turn that wrote nothing", () => {
    expect(answers([you("1"), say("2"), you("3"), say("4")], true)).toEqual(["2"]);
    expect(answers([you("1"), tool("2")])).toEqual([]);
  });
  it("isn't what a message sent into the running turn cut off", () => {
    expect(answers([you("1"), say("2"), steered, say("4")])).toEqual(["4"]);
  });
  it("groups apart what something other than you started", () => {
    expect(blocksOf(turnsOf([you("1"), say("2"), report("3"), say("4")]), true, false).map((b) => b.aside)).toEqual([
      false,
      true,
    ]);
  });
});
