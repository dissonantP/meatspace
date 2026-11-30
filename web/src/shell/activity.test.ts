import { describe, expect, it } from "vitest";
import type { Space } from "../spaces/spaces";
import { newActivity } from "./activity";

const space = (id: string, extra: Partial<Space> = {}) =>
  ({
    id,
    name: id.toUpperCase(),
    state: "idle",
    newUpdates: false,
    children: [],
    agentCli: "claude",
    ...extra,
  }) as Space;

describe("newActivity", () => {
  it("reports a space that became news, but not one that already was", () => {
    const quiet = space("a");
    const news = space("a", { reason: "new_updates", newUpdates: true });
    expect(newActivity(new Map([["a", ""]]), [news])).toEqual([{ spaceId: "a", name: "A", reason: "new_updates" }]);
    expect(newActivity(new Map([["a", "new_updates:"]]), [news])).toEqual([]);
    expect(newActivity(new Map([["a", ""]]), [quiet])).toEqual([]);
  });
  it("skips the space you're looking at", () => {
    expect(newActivity(new Map(), [space("a", { reason: "crashed" })], "a")).toEqual([]);
  });
  it("counts a new request as news again", () => {
    const blocked = (message: string) =>
      space("a", {
        reason: "blocked",
        state: "blocked",
        waiting: { kind: "question", requestId: message, message } as Space["waiting"],
      });
    expect(newActivity(new Map([["a", "blocked:one"]]), [blocked("two")])).toEqual([
      { spaceId: "a", name: "A", reason: "blocked", text: "two" },
    ]);
  });
});
