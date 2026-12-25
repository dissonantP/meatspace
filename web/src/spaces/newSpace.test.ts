import { expect, test } from "vitest";
import { newSpaceCli } from "./newSpace";

const codexOnly = [
  { id: "claude" as const, status: "not-logged-in" as const },
  { id: "codex" as const, status: "ready" as const },
];

test("the form starts on the default agent CLI, or on a ready one while the default isn't", () => {
  expect(newSpaceCli("claude", "local")).toBe("claude");
  expect(newSpaceCli("claude", "local", codexOnly)).toBe("codex");
  expect(newSpaceCli("claude", "other-host", codexOnly)).toBe("claude");
});
