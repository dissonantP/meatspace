import type { ReplyFormat } from "@meatspace/shared";
import { expect, test } from "vitest";
import { FORMAT_INSTRUCTIONS, formatNews, replyInstructions, type ToldFormat } from "./reply-format";

const of = (format: ReplyFormat, prompt = "") => ({ format, prompt });

function told(start?: ToldFormat) {
  let value = start;
  return {
    get: () => value,
    set: (next: ToldFormat) => {
      value = next;
    },
  };
}

test("nothing is said until the user changes the format, then once", () => {
  const session = told();
  expect(formatNews(of("html"), session)).toBeUndefined();
  expect(formatNews(of("openui"), session)).toContain("OpenUI Lang");
  expect(formatNews(of("openui"), session)).toBeUndefined();
  expect(formatNews(of("html"), session)).toContain(FORMAT_INSTRUCTIONS.html);
});

test("a session that may have lost it is told again", () => {
  expect(formatNews(of("text"), told("stale"))).toContain(FORMAT_INSTRUCTIONS.text);
});

test("only the format that's on is described", () => {
  for (const [format, said] of Object.entries(FORMAT_INSTRUCTIONS))
    expect(said.includes("OpenUI")).toBe(format === "openui");
});

test("the user's prompt goes with any format, a change reaches the session once, and so does its end", () => {
  const session = told();
  const said = formatNews(of("openui", "Lead with the answer."), session);
  expect(said).toContain(replyInstructions(of("openui", "Lead with the answer.")));
  expect(said).toContain("over your output style");
  expect(formatNews(of("openui", "Lead with the answer."), session)).toBeUndefined();
  expect(formatNews(of("openui", "Be terse."), session)).toContain("Be terse.");
  expect(formatNews(of("openui"), session)).toContain("no longer applies");
});
