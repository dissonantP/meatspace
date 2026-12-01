import { beforeEach, expect, test } from "vitest";
import { noteBoot, resetRestarts } from "./serverRestart";

beforeEach(resetRestarts);

test("the first boot id is the baseline; a different one is a restart, once", () => {
  expect(noteBoot("a")).toBe(false);
  expect(noteBoot("a")).toBe(false);
  expect(noteBoot("b")).toBe(true);
  expect(noteBoot("b")).toBe(false);
});
