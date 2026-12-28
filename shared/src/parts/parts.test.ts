import { expect, test } from "vitest";
import { asks, plainReply } from "../quiet";
import { segments } from "./blocks";
import { readParts } from "./read";
import { partText } from "./text";

const fence = (body: string) => `\`\`\`openui\n${body}\n\`\`\``;
const board = (...parts: string[]) =>
  [`root = Board([${parts.map((_, i) => `p${i}`)}])`, ...parts.map((p, i) => `p${i} = ${p}`)].join("\n");

test("each part is read with its arguments in order", () => {
  const source = board(
    'Figure("Yes.", "Bookings still go through.", "good")',
    'List([["Payments off", "3 bookings", "done"], ["Still off"]], "How I checked")',
    'Table(["Search", "Found"], [["Finch", 88]], null, "Finch")',
    'Chart("bar", ["a", "b"], [1, 2])',
    'Choice("Where should they go?", [["Cloud", "$6"], ["Server"]], "Cloud")',
  );
  expect(readParts(source)?.map((p) => p.part)).toEqual(["Figure", "List", "Table", "Chart", "Choice"]);
});

test("the plain form reads as Markdown, a choice ending on its question", () => {
  const reply = `Looked into it.\n\n${fence(board('Figure("4 of 6 done.")', 'Choice("Which one?", [["A", "fast"], ["B"]], "A")'))}`;
  expect(plainReply(reply)).toBe("Looked into it.\n\n**4 of 6 done.**\n\n- A (my pick): fast\n- B\n\nWhich one?");
  expect(asks(reply)).toBe(true);
});

test.each([
  ["a sentence among the statements", `${board('Figure("x")')}\nAnd one more thing.`],
  ["an unused statement", `${board('Figure("x")')}\nlost = Figure("y")`],
  ["a name given twice", `${board('Figure("x")')}\np0 = Figure("y")`],
  ["an argument too many", board('Note("x", "bad", "y")')],
  ["an unknown part", board('Image("https://example.com/a.png")')],
  ["a value that isn't written out", board("Figure(1 + 2)")],
  ["a tool call", board("Figure(@Run(x))")],
  ["a chart of words", board('Chart("bar", ["a"], ["b"])')],
  ["too many parts", board(...Array(13).fill('Note("x")'))],
  ["too long a block", board(`Note("${"x".repeat(20_000)}")`)],
  ["deep nesting", `root = Board(${"[".repeat(5000)}${"]".repeat(5000)})`],
  ["half a block", 'root = Board([a])\na = Figure("Ye'],
])("%s leaves the block readable", (_, source) => {
  expect(readParts(source)).toBeUndefined();
  expect(plainReply(fence(source))).toBe(fence(source));
});

test("only a block of its own is one", () => {
  const quoted = `\`\`\`\`md\n${fence(board('Figure("x")'))}\n\`\`\`\``;
  expect(segments(quoted)).toEqual([{ text: quoted }]);
  expect(segments("a\n```openui\nroot =")).toEqual([
    { text: "a\n" },
    { source: "root =", fence: "```openui\nroot =", closed: false },
  ]);
});

test("leaves a block that would lose a cell, a value or an option's name as code", () => {
  for (const source of [
    'root = Board([a])\na = Table(["A"], [["1", "2"]])',
    'root = Board([a])\na = Chart("bar", ["x"], [1, 2])',
    'root = Board([a])\na = Choice("Which?", [[""]])',
  ])
    expect(readParts(source)).toBeUndefined();
});

test("writes the other parts out as Markdown", () => {
  const parts = readParts(
    'root = Board([t, c, s, n])\nt = Table(["Name", "Cost"], [["A", "$1"]], "Plans", "A")\nc = Chart("bar", ["x"], [2], null, "MB")\ns = Steps([["Build", "2 min", "done"]])\nn = Note("Careful.", "warn")',
  );
  expect(parts?.map(partText)).toEqual([
    "**Plans**\n\n| Name | Cost |\n| --- | --- |\n| A (my pick) | $1 |",
    "- x: 2 MB",
    "1 of 1 done.\n\n- Build: 2 min (done)",
    "Careful.",
  ]);
});

test("hostile source is refused at once: names naming names, a long fence line, an option that isn't its button", () => {
  const bomb = ["root = Board([a])", 'a = Table(["c"], x40)', 'x0 = ["a"]'];
  for (let i = 1; i <= 40; i++) bomb.push(`x${i} = [x${i - 1}, x${i - 1}]`);
  const started = performance.now();
  expect(readParts(bomb.join("\n"))).toBeUndefined();
  expect(readParts('root = Board([a, a])\na = Note("x")')).toBeUndefined();
  segments(`openui\n\`\`\`${"a".repeat(100_000)}\``);
  expect(performance.now() - started).toBeLessThan(500);
  for (const name of ['"/clear"', '"a\\nb"', `"${"a".repeat(81)}"`])
    expect(readParts(`root = Board([a])\na = Choice("Which?", [[${name}]])`)).toBeUndefined();
});
