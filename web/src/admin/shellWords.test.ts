import { expect, test } from "vitest";
import { joinWords, splitWords } from "./shellWords";

test("splits like a shell, without expanding anything", () => {
  expect(splitWords("ssh -T  debian claude-agent-acp")).toEqual(["ssh", "-T", "debian", "claude-agent-acp"]);
  expect(splitWords(`sh -c 'cd /x && exec "$A"'`)).toEqual(["sh", "-c", `cd /x && exec "$A"`]);
  expect(splitWords(`a "b \\"c\\" \\\\d" e\\ f ''`)).toEqual(["a", `b "c" \\d`, "e f", ""]);
  expect(splitWords("  ")).toEqual([]);
  expect(splitWords("sh -c 'open")).toBeUndefined();
});

test("joined words read back the same", () => {
  for (const words of [
    ["ssh", "-T", "box", "claude-agent-acp"],
    ["sh", "-c", "mkdir -p /a && exec tsx it's.ts", ""],
    ["a\\b", 'say "hi"', "$HOME"],
  ])
    expect(splitWords(joinWords(words))).toEqual(words);
  expect(joinWords(["ssh", "-o", "ConnectTimeout=2", "user@box"])).toBe("ssh -o ConnectTimeout=2 user@box");
});
