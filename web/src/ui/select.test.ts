import { describe, expect, it } from "vitest";
import { findOption } from "./Field";

const options = ["Home", "Alpha", "Beta", "Alps"].map((label) => ({ value: label, label }));

describe("findOption", () => {
  it("goes on to the next that starts with a letter", () => {
    expect(findOption(options, 0, "a")?.label).toBe("Alpha");
    expect(findOption(options, 1, "a")?.label).toBe("Alps");
  });

  it("stays while more letters still fit, and takes the middle of a name", () => {
    expect(findOption(options, 1, "al")?.label).toBe("Alpha");
    expect(findOption(options, 0, "et")?.label).toBe("Beta");
  });

  it("skips what can't be picked", () => {
    const some = [...options.slice(0, 1), { value: "x", label: "Alpha", disabled: true }, ...options.slice(2)];
    expect(findOption(some, 0, "a")?.label).toBe("Alps");
  });
});
