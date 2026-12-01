import { expect, test } from "vitest";
import { workingLabel } from "./Chat";

test("the wait says where your message is", () => {
  expect(workingLabel("asleep", true)).toBe("Waking…");
  expect(workingLabel("idle", true)).toBe("Sending your message…");
  expect(workingLabel("running", true)).toBe("Working…");
  expect(workingLabel("running", false)).toBe("Working…");
});
