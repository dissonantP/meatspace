import type { AgentSession, ChatItem, SessionEvent } from "@meatspace/shared";
import { describe, expect, it } from "vitest";
import { applyEvents, type SessionView } from "./sessionStream";

const empty: SessionView = { items: [], commands: [], queue: [], delivered: [] };
const text = (t: string): ChatItem => ({ kind: "message", role: "agent", content: [{ type: "text", text: t }] });
const item = (index: number, t: string): SessionEvent => ({ type: "item", index, history: false, item: text(t) });
const session = { id: "s", state: "idle" } as AgentSession;

describe("applyEvents", () => {
  it("sets and replaces items by index, in one batch, without touching the view it was given", () => {
    const before = applyEvents(empty, [item(0, "a")]);
    const after = applyEvents(before, [item(1, "b"), item(0, "a2")]);
    expect(after.items.map((i) => (i.item as { content: { text: string }[] }).content[0]?.text)).toEqual(["a2", "b"]);
    expect(before.items).toHaveLength(1);
  });

  it("keeps the chat shown through a reset until the new one is whole", () => {
    const shown = applyEvents(empty, [item(0, "old"), { type: "session", session }]);
    const midway = applyEvents(shown, [{ type: "reset", epoch: "e2" }, item(0, "new")]);
    expect(midway.items).toBe(shown.items);
    expect(midway.next).toHaveLength(1);
    const whole = applyEvents(midway, [{ type: "session", session }]);
    expect(whole.next).toBeUndefined();
    expect(whole.items).toBe(midway.next);
  });

  it("applies a whole replay in a reset-and-items batch to one chat", () => {
    const events: SessionEvent[] = [
      { type: "reset", epoch: "e" },
      item(0, "a"),
      item(1, "b"),
      { type: "session", session },
    ];
    const view = applyEvents(empty, events);
    expect(view.items).toHaveLength(2);
    expect(view.session).toBe(session);
  });
});
