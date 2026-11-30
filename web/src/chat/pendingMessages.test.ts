import type { ChatItem } from "@meatspace/shared";
import { describe, expect, it } from "vitest";
import { arrived, type PendingMessage } from "./pendingMessages";

const user = (text: string): ChatItem => ({ kind: "message", role: "user", content: [{ type: "text", text }] });
const pending = (change: Partial<PendingMessage> = {}): PendingMessage => ({
  key: 0,
  text: "hello",
  status: "sending",
  base: 1,
  post: async () => new Response(),
  ...change,
});

describe("arrived", () => {
  it("is not until the stream has the message after those it had when sent", () => {
    expect(arrived(pending(), [user("hello")], [])).toBe(false);
    expect(arrived(pending(), [user("hello"), user("other")], [])).toBe(false);
    expect(arrived(pending(), [user("old"), user("hello")], [])).toBe(true);
  });

  it("sees the message under a preamble or briefing", () => {
    expect(arrived(pending(), [user("old"), user("preamble\n\nhello")], [])).toBe(true);
  });

  it("is when its entry waits in the queue", () => {
    const entry = { id: "e1", kind: "user" as const, text: "hello" };
    expect(arrived(pending(), [], [entry])).toBe(false);
    expect(arrived(pending({ entryId: "e1" }), [], [entry])).toBe(true);
  });
});
