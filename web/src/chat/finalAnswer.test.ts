import { describe, expect, it } from "vitest";
import { finalAnswer, turnsOf } from "./Chat";

const agent = (n: string): any => ({
  at: n,
  message: { kind: "message", role: "agent", content: [{ type: "text", text: n }] },
});
const tool = (n: string): any => ({ at: n, rows: [{ at: n, item: { kind: "tool_call" } }] });
const inbox = (n: string): any => ({ at: n, rows: [{ at: n, item: { kind: "inbox", text: "" } }] });

describe("finalAnswer", () => {
  it("keeps the last text and ignores calls after it", () => {
    const [a, t, b, t2] = [agent("a"), tool("t"), agent("b"), tool("t2")];
    expect(finalAnswer([tool("x"), a, t, b, t2])).toEqual([a, b]);
  });
  it("skips a flagged reply, keeping the answer before it", () => {
    const [a, b] = [agent("a"), agent("b")];
    b.message.quiet = true;
    expect(finalAnswer([a, b])).toEqual([a]);
    expect(finalAnswer([b])).toEqual([]);
  });
  it("is empty without agent text", () => {
    expect(finalAnswer([tool("1")])).toEqual([]);
  });
});

describe("turnsOf", () => {
  const user = (n: string): any => ({ at: n, message: { kind: "message", role: "user", content: [] } });
  it("starts a turn at your message and at each inbox entry", () => {
    const [u, a, i1, b, i2, i3, c] = [
      user("u"),
      agent("a"),
      inbox("i1"),
      agent("b"),
      inbox("i2"),
      inbox("i3"),
      agent("c"),
    ];
    expect(turnsOf([u, a, i1, b, i2, i3, c])).toEqual([[u, a], [i1, b], [i2], [i3, c]]);
  });
  const briefing = (n: string): any => ({ at: n, rows: [{ at: n, item: { kind: "briefing", text: "" } }] });
  it("keeps the briefings on your message in its turn", () => {
    const [t, b1, b2, u, a] = [tool("t"), briefing("b1"), briefing("b2"), user("u"), agent("a")];
    expect(turnsOf([t, b1, b2, u, a])).toEqual([[t], [b1, b2, u, a]]);
  });
  it("keeps briefings on top of an inbox entry in its turn", () => {
    const [t, b, i, a] = [tool("t"), briefing("b"), inbox("i"), agent("a")];
    expect(turnsOf([t, b, i, a])).toEqual([[t], [b, i, a]]);
  });
});
