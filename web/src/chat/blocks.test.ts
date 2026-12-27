import { describe, expect, it } from "vitest";
import { blocksOf, drawnBlocks, turnsOf } from "./Chat";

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
  it("names a box the same however much of it is drawn", () => {
    const blocks = blocksOf(turnsOf([report("1"), tool("2"), report("3"), tool("4")]), true, true);
    const boxes = (from: number) => drawnBlocks(blocks, from).flatMap((b) => b.parts.map((p) => p.box));
    expect(new Set([...boxes(0), ...boxes(3)])).toEqual(new Set(["box-1"]));
  });
  it("keeps an earlier question in sight too", () => {
    const runs = [report("1"), say("2", "Shall I?"), tool("3"), tool("4"), say("5"), say("6", "x", true)];
    expect(shape(runs)).toEqual([["1", "2", ["3", "4", "5", "6"]]]);
  });
});

describe("what a turn leaves in sight", () => {
  const note = (at: string) => say(at, "Checking the logs.");
  const finding = "The restart drops the queue. ".repeat(12);

  it("keeps your answer where it was, above the work that followed", () => {
    const runs = [you("1"), say("2", "Yes, it does."), tool("3"), note("4"), tool("5"), tool("6"), say("7")];
    expect(shape(runs)).toEqual([["1", "2", ["3", "4", "5", "6"], "7"]]);
  });
  it("folds progress notes, and keeps what's long, laid out or a question", () => {
    const boxed = '<div style="padding:1em">Done</div>';
    for (const text of [finding, "- one\n- two", boxed, "Which one?"]) {
      const runs = [you("1"), tool("2"), note("3"), say("4", text), tool("5"), tool("6"), say("7")];
      expect(shape(runs)).toEqual([["1", ["2", "3"], "4", ["5", "6"], "7"]]);
    }
  });
  it("doesn't count colors toward a note's length", () => {
    const styled = `<span style="color:teal;${"padding:0;".repeat(40)}">Checking.</span>`;
    const runs = [you("1"), tool("2"), say("3", styled), tool("4"), tool("5"), say("6")];
    expect(shape(runs)).toEqual([["1", ["2", "3", "4", "5"], "6"]]);
  });
  it("folds notes with a single call between each", () => {
    const runs = [you("1"), tool("2"), note("3"), tool("4"), note("5"), tool("6"), note("7"), tool("8"), say("9")];
    expect(shape(runs)).toEqual([["1", ["2", "3", "4", "5", "6"], "7", ["8"], "9"]]);
  });
  it("keeps a question with more said after it", () => {
    const runs = [
      you("1"),
      tool("2"),
      say("3", "Delete them? I'll keep them for now."),
      tool("4"),
      tool("5"),
      say("6"),
    ];
    expect(shape(runs)).toEqual([["1", ["2"], "3", ["4", "5"], "6"]]);
  });
  it("folds a note that opens a turn another agent started", () => {
    const runs = [report("1"), note("2"), tool("3"), tool("4"), say("5")];
    expect(shape(runs)).toEqual([["1", ["2", "3", "4"], "5"]]);
  });
  it("moves nothing you could see when the turn ends", () => {
    const runs = [you("1"), say("2"), tool("3"), say("4", finding), tool("5"), say("6")];
    expect(shape(runs, true, true)).toEqual(shape(runs));
  });
  it("still folds a long reply of a turn that ends muted", () => {
    const runs = [report("1"), say("2", finding), tool("3"), say("4", "x", true)];
    expect(shape(runs)).toEqual([["1", ["2", "3", "4"]]]);
  });
});
