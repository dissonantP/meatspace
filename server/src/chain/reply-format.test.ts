import { expect, test } from "vitest";
import { FORMAT_INSTRUCTIONS, formatNews, type ToldFormat } from "./reply-format";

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
  expect(formatNews("html", session)).toBeUndefined();
  expect(formatNews("openui", session)).toContain("OpenUI Lang");
  expect(formatNews("openui", session)).toBeUndefined();
  expect(formatNews("html", session)).toContain(FORMAT_INSTRUCTIONS.html);
});

test("a session that may have lost it is told again", () => {
  expect(formatNews("text", told("stale"))).toContain(FORMAT_INSTRUCTIONS.text);
});

test("only the format that's on is described", () => {
  for (const [format, said] of Object.entries(FORMAT_INSTRUCTIONS))
    expect(said.includes("OpenUI")).toBe(format === "openui");
});
