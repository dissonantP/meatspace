import { expect, test } from "vitest";
import { askedIn, closingQuestion, replyEnd } from "./question";

test("the question a reply ends on, also with only its code after it", () => {
  expect(closingQuestion("News.\n\nShall I?")).toBe("Shall I?");
  expect(closingQuestion("**Shall I run this?**\n\n```sh\nls\n\nls x?\n```\n")).toBe("**Shall I run this?**");
  expect(closingQuestion("Done.\n\n```js\nlet a;\n\na ? 2 : 3?\n```")).toBeUndefined();
  expect(closingQuestion("Why did it fail? The disk was full.")).toBeUndefined();
  expect(closingQuestion("Shall I?\n\nEither way it's fine.")).toBeUndefined();
});

test("what a reply asks is in its words, not in the command it ends on", () => {
  const command = "```fish\ncd ~/tools; and make run\n```";
  expect(askedIn(`Run this and tell me what it printed:\n\n${command}`)).toBe("Run this and tell me what it printed:");
  expect(askedIn(`Shall I run it?\n\n${command}`)).toBe("Shall I run it?");
  expect(askedIn(command)).toBe("");
});

test("the end of a long reply that starts inside a code block still reads it as code", () => {
  const reply = `\`\`\`sh\n${"echo hi\n".repeat(20)}\`\`\`\n\nRun that and tell me.`;
  expect(askedIn(replyEnd(reply, 60))).toBe("Run that and tell me.");
  expect(replyEnd("Short.", 60)).toBe("Short.");
});
