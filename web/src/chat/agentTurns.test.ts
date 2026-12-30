import { describe, expect, it } from "vitest";
import { blocksOf, drawnBlocks, turnsOf } from "./Chat";
import { nameInPrompt } from "./inboxEntries";

const say = (at: string, text = "Noted.", reply = false): any => ({
  at,
  message: { kind: "message", role: "agent", content: [{ type: "text", text }], reply },
});
const row = (at: string, item: object): any => ({ at, rows: [{ at, item }] });
const tool = (at: string) => row(at, { kind: "tool_call" });
const notice = (at: string, title: string) => row(at, { kind: "notice", notice: { title } });
const inbox = (at: string, kind: string) => row(at, { kind: "inbox", entry: { kind }, text: "" });
const message = (at: string) => inbox(at, "message");
const you = (at: string, steering = false): any => ({
  at,
  message: { kind: "message", role: "user", content: [], steering },
});

/** A block's pieces: a run by its position, a row of steps by theirs, another agent's turn by what's inside. */
const piece = (p: any): any => p.run?.at ?? p.steps?.map((s: any) => s.at) ?? { in: p.received.parts.map(piece) };
const blocks = (runs: any[], { collapse = true, working = false } = {}) =>
  blocksOf(turnsOf(runs), collapse, working, working, true);
const shape = (runs: any[], options?: Parameters<typeof blocks>[1]) =>
  blocks(runs, options).map((b) => b.parts.map(piece));

describe("another agent's turn as one row", () => {
  it("holds the message and the steps, and leaves what's for you after it", () => {
    const runs = [message("1"), tool("2"), say("3"), tool("4"), tool("5"), say("6")];
    expect(shape(runs)).toEqual([[{ in: ["1", ["2", "3", "4", "5"]] }, "6"]]);
    expect(shape(runs, { collapse: false })).toEqual([[{ in: ["1", "2", "3", "4", "5"] }, "6"]]);
    expect(
      blocks(runs)[0]
        ?.parts.filter((p) => p.answer)
        .map((p) => p.at),
    ).toEqual(["6"]);
  });

  it("is for a brief and a report too, and nothing else", () => {
    for (const kind of ["brief", "report", "auto_report"])
      expect(shape([inbox("1", kind), tool("2")])).toEqual([[{ in: ["1", ["2"]] }]]);
    for (const kind of ["task", "script", "briefing", "tracker", "workflow", "site", "user"])
      expect(shape([inbox("1", kind), tool("2")])).toEqual([["1", ["2"]]]);
    expect(shape([you("1"), tool("2"), say("3")])).toEqual([["1", ["2"], "3"]]);
  });

  it("holds what was written along the way, not the reply or a question", () => {
    const runs = [message("1"), say("2", "Looking."), say("3", "Shall I?"), tool("4"), say("5")];
    expect(shape(runs)).toEqual([[{ in: ["1", ["2", "4"]] }, "3", "5"]]);
    expect(shape(runs, { collapse: false })).toEqual([[{ in: ["1", "2", "4"] }, "3", "5"]]);
  });

  it("keeps a reply outside once a turn of the agent's own has joined it", () => {
    const runs = [message("1"), say("2", "Worth passing on.", true), tool("3"), say("4")];
    expect(shape(runs)).toEqual([[{ in: ["1", ["3"]] }, "2", "4"]]);
  });

  it("leaves cards and warnings outside, not a finished compaction", () => {
    const card = { at: "3", permission: {}, tool: {} };
    const question = { at: "4", question: {} };
    const runs = [message("1"), tool("2"), card, question, notice("5", "Stopped"), notice("6", "Compacted")];
    expect(shape(runs)).toEqual([[{ in: ["1", ["2", "6"]] }, "3", "4", "5"]]);
  });

  it("never holds what you write into it while it runs", () => {
    const runs = [message("1"), tool("2"), you("3", true), tool("4"), say("5")];
    expect(shape(runs)).toEqual([[{ in: ["1", ["2"]] }], ["3", ["4"], "5"]]);
  });

  it("is one row of its own until a message is told it goes on", () => {
    const runs = [message("1"), tool("2"), message("3"), say("4")];
    expect(shape(runs)).toEqual([[{ in: ["1", ["2"]] }], [{ in: ["3"] }, "4"]]);
    const told = row("3", { kind: "inbox", entry: { kind: "message" }, text: "", told: true });
    expect(shape([message("1"), tool("2"), told, say("4")])).toEqual([[{ in: ["1", ["2"]] }, { in: ["3"] }, "4"]]);
  });

  it("holds the running turn's current step, by itself", () => {
    expect(shape([message("1"), tool("2"), tool("3")], { working: true })).toEqual([[{ in: ["1", ["2"], "3"] }]]);
  });

  it("is drawn whole or not at all", () => {
    const all = blocks([message("1"), tool("2"), tool("3"), say("4")]);
    expect(drawnBlocks(all, 3)[0]?.parts.map(piece)).toEqual([{ in: ["1", ["2", "3"]] }, "4"]);
    expect(drawnBlocks(all, 4)[0]?.parts.map(piece)).toEqual(["4"]);
  });
});

describe("the sender named in the prompt", () => {
  const prompt = (head: string) => `[Meatspace inbox, entry e1] ${head} Everything below is theirs.\n\nHi.`;
  it("is the agent, or the machine it's on", () => {
    expect(nameInPrompt(prompt("A message from Shed (agent a1). It's from another agent."))).toBe("Shed");
    expect(nameInPrompt(prompt("A brief from your manager, Garden (work) (agent a1)."))).toBe("Garden (work)");
    expect(nameInPrompt(prompt('A report from an agent on the machine "attic" (agent a1).'))).toBe(
      'an agent on the machine "attic"',
    );
    expect(nameInPrompt(prompt("Meatspace reports on Shed (agent a1), which you manage."))).toBe("Shed");
  });
  it("is unknown once it was gone when the message was delivered", () => {
    expect(nameInPrompt(prompt("A message from agent a1. It's from another agent."))).toBeUndefined();
  });
});

describe("with the setting off", () => {
  const shown = (runs: any[], collapse: boolean) =>
    blocksOf(turnsOf(runs), collapse, false).map((b) => b.parts.map(piece));

  it("shows the reply of a turn an agent or a schedule started", () => {
    for (const kind of ["message", "task", "script"]) {
      const runs = [inbox("1", kind), say("2", "<nothing-new/> Same.")];
      expect(shown(runs, true)).toEqual([["1", "2"]]);
      expect(shown(runs, false)).toEqual([["1", "2"]]);
    }
  });

  it("folds an agent's passing remark into its steps only when tool calls collapse", () => {
    const runs = [message("1"), say("2", "Looking."), tool("3"), say("4")];
    expect(shown(runs, true)).toEqual([["1", ["2", "3"], "4"]]);
    expect(shown(runs, false)).toEqual([["1", "2", "3", "4"]]);
  });
});
