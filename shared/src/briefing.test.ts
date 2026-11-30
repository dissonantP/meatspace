import { expect, test } from "vitest";
import { briefingBody, briefingEnd, briefingStart, splitBriefing, splitBriefings } from "./briefing";
import { inboxEntryOf, inboxPromptStart } from "./inbox";

test("a briefing on top of a prompt splits off; anything else is left as is", () => {
  const briefing = `${briefingStart("ab12")} What changed.\n\nFacts:\n- x\n${briefingEnd("ab12")}`;
  expect(splitBriefing(`${briefing}\n\nhello\nthere`)).toEqual({
    briefing: briefing.slice(0, -briefingEnd("ab12").length - 1),
    text: "hello\nthere",
  });
  expect(splitBriefing("hello")).toEqual({ text: "hello" });
  // No end line (or another briefing's): not split.
  expect(splitBriefing(`${briefingStart("ab12")} x\n${briefingEnd("cd34")}\n\nhi`).briefing).toBeUndefined();
});

test("every briefing on top of a prompt splits off, and shows without its start and end lines", () => {
  const one = `${briefingStart("ab12")} What changed in A.\n\nSummary A.\n\nFacts:\n- a\n${briefingEnd("ab12")}`;
  const two = `${briefingStart("cd34")} What changed in B.\n\nFacts:\n- b\n${briefingEnd("cd34")}`;
  const { briefings, text } = splitBriefings(`${one}\n\n${two}\n\nhello`);
  expect(text).toBe("hello");
  expect(briefings.map(briefingBody)).toEqual(["Summary A.\n\nFacts:\n- a", "Facts:\n- b"]);
  expect(splitBriefings("hello")).toEqual({ briefings: [], text: "hello" });
});

test("a prompt that delivered an inbox entry names it", () => {
  expect(inboxEntryOf(`${inboxPromptStart("e-1")} A report from x.\n\ndone`)).toBe("e-1");
  expect(inboxEntryOf("hello [Meatspace inbox, entry e-1]")).toBeUndefined();
});
