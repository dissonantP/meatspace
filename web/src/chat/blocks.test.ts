import { describe, expect, it } from "vitest";
import { blocksOf, turnsOf } from "./Chat";

const say = (at: string, text = "Noted.", quiet = false): any => ({
  at,
  message: { kind: "message", role: "agent", content: [{ type: "text", text }], quiet },
});
const tool = (at: string): any => ({ at, rows: [{ at, item: { kind: "tool_call" } }] });
const report = (at: string): any => ({
  at,
  rows: [{ at, item: { kind: "inbox", entry: { kind: "report" }, text: "" } }],
});
const you = (at: string): any => ({ at, message: { kind: "message", role: "user", content: [] } });

const shape = (runs: any[], collapse = true, working = false) =>
  blocksOf(turnsOf(runs), collapse, working).map((b) => b.parts.map((p) => p.run?.at ?? p.steps?.map((s) => s.at)));

describe("blocksOf", () => {
  it("joins agent-to-agent turns with nothing written to you between them", () => {
    const runs = [report("1"), tool("2"), say("3", "x", true), report("4"), say("5", "y", true)];
    expect(shape(runs)).toEqual([["1", ["2", "3"], "4", ["5"]]]);
  });
  it("starts another block after a reply to you, and at your message", () => {
    const runs = [report("1"), say("2"), report("3"), tool("4"), you("5"), say("6")];
    expect(shape(runs)).toEqual([
      ["1", "2"],
      ["3", ["4"]],
      ["5", "6"],
    ]);
  });
  it("folds what was written between steps when the turn ends muted", () => {
    const runs = [report("1"), say("2"), tool("3"), say("4", "x", true), report("5")];
    expect(shape(runs)).toEqual([["1", ["2", "3", "4"], "5"]]);
    expect(shape(runs, false)).toEqual([["1", ["2", "4"], "3", "5"]]);
  });
  it("leaves a question there in sight", () => {
    const runs = [report("1"), say("2", "Shall I?"), tool("3"), say("4", "x", true)];
    expect(shape(runs)).toEqual([["1", "2", ["3", "4"]]]);
  });
  it("keeps the running turn's current step in the block", () => {
    const runs = [report("1"), report("2"), tool("3")];
    expect(shape(runs, true, true)).toEqual([["1", "2", "3"]]);
  });
  it("keeps an earlier question in sight too", () => {
    const runs = [report("1"), say("2", "Shall I?"), tool("3"), tool("4"), say("5"), say("6", "x", true)];
    expect(shape(runs)).toEqual([["1", "2", ["3", "4", "5", "6"]]]);
  });
});

describe("what a turn leaves in sight", () => {
  it("shows everything written to you, each where it was, and folds the steps between", () => {
    const runs = [you("1"), say("2"), tool("3"), say("4"), tool("5"), tool("6"), say("7"), tool("8")];
    expect(shape(runs)).toEqual([["1", "2", ["3"], "4", ["5", "6"], "7", ["8"]]]);
  });
  it("shows what was written between steps in a turn another agent started that answers you", () => {
    const runs = [report("1"), say("2"), tool("3"), tool("4"), say("5")];
    expect(shape(runs)).toEqual([["1", "2", ["3", "4"], "5"]]);
  });
  it("folds a muted reply in your turn, and nothing else you were told", () => {
    const runs = [you("1"), say("2"), tool("3"), say("4", "x", true)];
    expect(shape(runs)).toEqual([["1", "2", ["3", "4"]]]);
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
    expect(answers([you("1"), say("2"), say("3"), tool("4"), you("5"), say("6"), say("7", "x", true)])).toEqual([
      "3",
      "6",
    ]);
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
