import type { ReplyFormat } from "@meatspace/shared";
import { expect, test } from "vitest";
import {
  FORMAT_INSTRUCTIONS,
  formatNews,
  NEEDS_RULE,
  replyInstructions,
  type ToldFormat,
  toldKey,
} from "./reply-format";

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
  const session = told(toldKey(of("html")));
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

test("instructions reworded since a session was told them reach it, once", () => {
  const session = told(toldKey(of("openui")).replace(/@.*/, "@000000000000"));
  expect(formatNews(of("openui"), session)).toContain(FORMAT_INSTRUCTIONS.openui);
  expect(formatNews(of("openui"), session)).toBeUndefined();
});

test("a key stored before it covered the instructions repeats only those reworded since", () => {
  // The rule about the needs-you markers came since all of these.
  for (const format of ["text", "markdown", "html"] as const)
    expect(formatNews(of(format), told(format))).toContain(NEEDS_RULE);
  expect(formatNews(of("html"), told())).toContain(NEEDS_RULE);
  expect(formatNews(of("openui"), told("openui"))).toContain(FORMAT_INSTRUCTIONS.openui);
  // sha256 of the prompt, as stored then
  expect(formatNews(of("text"), told("text:28c7339ead79"))).toContain("no longer applies");
});
