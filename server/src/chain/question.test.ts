import { expect, test } from "vitest";
import { closingQuestion } from "./question";

test("the question a reply ends on, also with only its code after it", () => {
  expect(closingQuestion("News.\n\nShall I?")).toBe("Shall I?");
  expect(closingQuestion("**Shall I run this?**\n\n```sh\nls\n\nls x?\n```\n")).toBe("**Shall I run this?**");
  expect(closingQuestion("Done.\n\n```js\nlet a;\n\na ? 2 : 3?\n```")).toBeUndefined();
  expect(closingQuestion("Why did it fail? The disk was full.")).toBeUndefined();
  expect(closingQuestion("Shall I?\n\nEither way it's fine.")).toBeUndefined();
});
