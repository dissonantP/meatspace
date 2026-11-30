import { expect, test } from "vitest";
import { languageOf, tokens } from "./codeHighlight";

test("a file's language is found by its extension, or a shell dotfile's by its name; anything else is plain", () => {
  expect(languageOf("site/index.HTML")).toBe("xml");
  expect(languageOf("src/App.tsx")).toBe("typescript");
  expect(languageOf(".github/ci.yml")).toBe("yaml");
  expect(languageOf("home/.bashrc")).toBe("bash");
  expect(languageOf("run.py")).toBe("python");
  expect(languageOf("notes.txt")).toBeUndefined();
  expect(languageOf(".env")).toBeUndefined();
  expect(languageOf("Makefile")).toBeUndefined();
});

test("tokens are where they are in the text, with their classes, the CSS inside HTML too", () => {
  const html = '<p class="a">x</p><style>b { color: red }</style>';
  const at = (t: { from: number; to: number; className: string }) => [html.slice(t.from, t.to), t.className];
  const found = tokens(html, "xml").map(at);
  expect(found).toContainEqual(["p", "hljs-tag hljs-name"]);
  expect(found).toContainEqual(['"a"', "hljs-tag hljs-string"]);
  expect(found).toContainEqual(["b", "hljs-selector-tag"]);
});
