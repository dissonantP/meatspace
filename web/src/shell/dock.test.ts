import { describe, expect, it } from "vitest";
import { nextAfterClose, withSpace } from "./dock";

describe("dock", () => {
  it("adds a space at the end once", () => {
    expect(withSpace(["a"], "b")).toEqual(["a", "b"]);
    expect(withSpace(["a", "b"], "a")).toEqual(["a", "b"]);
  });
  it("opens the next space along when the open one closes, else the one before, else none", () => {
    expect(nextAfterClose(["a", "b", "c"], "b")).toBe("c");
    expect(nextAfterClose(["a", "b", "c"], "c")).toBe("b");
    expect(nextAfterClose(["a"], "a")).toBeUndefined();
  });
});
