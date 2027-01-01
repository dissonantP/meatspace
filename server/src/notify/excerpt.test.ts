import { expect, test } from "vitest";
import { excerpt } from "./excerpt";

test("the start of a reply, without its markup and markers", () => {
  const reply =
    "## Done\n\n- **Fixed** the `login` [page](https://example.com/x)\n\n```sh\nsecret\n```\n<needs-nothing/>";
  expect(excerpt(reply)).toBe("Done Fixed the login page");
});

test("ready-made parts read as words", () => {
  expect(excerpt('```openui\nroot = Board([a])\na = Figure("Yes.", "It works.")\n```')).toBe("Yes. It works.");
});

test("a long one is cut, and one with nothing to say is empty", () => {
  expect(excerpt("word ".repeat(100))).toHaveLength(180);
  expect(excerpt("<nothing-new/>")).toBe("");
});

test("a text made to slow it down doesn't", () => {
  const from = performance.now();
  for (const text of ["[", "[[", "[a](", " ", "<a ", "`", "\n```"]) excerpt(`${text.repeat(200_000)}x`);
  expect(performance.now() - from).toBeLessThan(5000);
});
