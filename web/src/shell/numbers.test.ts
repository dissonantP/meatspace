import { expect, test } from "vitest";
import { formatTokens } from "./numbers";

test("formatTokens shortens counts to k and M", () => {
  expect([0, 950, 1200, 31000, 160000, 1_000_000, 1_500_000].map(formatTokens)).toEqual([
    "0",
    "950",
    "1.2k",
    "31k",
    "160k",
    "1M",
    "1.5M",
  ]);
});
