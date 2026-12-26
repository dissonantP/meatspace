import { describe, expect, it } from "vitest";
import { isQuiet, plainReply, QUIET_TOKEN } from "./quiet";
import { isStyled, withoutStyling } from "./styling";

describe("styled replies", () => {
  it("are those with a listed tag outside code", () => {
    expect(isStyled('All <span style="color:teal">good</span>.')).toBe(true);
    expect(isStyled("a<br/>b")).toBe(true);
    for (const text of [
      "Use `<b>` here",
      "```\n<div>\n```",
      "<your-id>",
      "Array<T>",
      "a < b > c",
      "<script>x</script>",
    ])
      expect(isStyled(text)).toBe(false);
  });

  it("read as plain Markdown without their tags, each block on its own lines", () => {
    expect(
      withoutStyling('<div style="padding:1em">\n\n**Two** things\n\n</div>\n<div class="ok">Done<br>now</div>'),
    ).toBe("**Two** things\n\nDone\nnow");
    expect(withoutStyling("<table><tr><td>One</td><td>Two</td></tr></table>")).toBe("One Two");
    expect(withoutStyling('<span title="a > b">x</span>')).toBe("x");
  });

  it("keep their links, lists and tables as Markdown's", () => {
    expect(withoutStyling('See <a href="https://x.example/a (1)">the <b>`page`</b></a>.')).toBe(
      "See [the `page`](https://x.example/a%20%281%29).",
    );
    expect(withoutStyling("<a href=/s/abc>Open")).toBe("[Open](/s/abc)");
    expect(withoutStyling("<ul><li>One</li><li><p>Two</p></li></ul>End")).toBe("- One\n- Two\n\nEnd");
    expect(withoutStyling("- <div>One</div>")).toBe("- One");
    expect(withoutStyling("| a | b |\n|---|---|\n| `x`<br>y | z |")).toBe("| a | b |\n|---|---|\n| `x` y | z |");
  });

  it("keep code as it was written", () => {
    const code = "```\na  \n\n\n\nb\n```";
    expect(withoutStyling(`<b>x</b>\n\n${code}`)).toBe(`x\n\n${code}`);
  });

  it("keep what isn't their styling", () => {
    for (const text of ["Set <your-id> in Map<K, V>", "`<b>`\n\n\n\nx  \ny", "a < b"])
      expect(withoutStyling(text)).toBe(text);
    expect(withoutStyling("<b>Use</b> `<b>` and <your-id>")).toBe("Use `<b>` and <your-id>");
  });

  it("are quiet or a question by what they say, not by their tags", () => {
    expect(isQuiet(`${QUIET_TOKEN}<p>Same report.</p>`)).toBe(true);
    expect(isQuiet(`${QUIET_TOKEN} <p>Shall I go on?</p>`)).toBe(false);
    expect(isQuiet(`<b>${QUIET_TOKEN}</b> Same.`)).toBe(false);
    expect(plainReply(`${QUIET_TOKEN} <b>Same</b> report.`)).toBe("Same report.");
  });

  it("take no longer for a hostile text", () => {
    const start = performance.now();
    for (const text of [
      "<b ".repeat(50_000),
      '<b "'.repeat(50_000),
      `<b ${"a='".repeat(50_000)}`,
      "<br>- ".repeat(50_000),
      `<b>x</b>${" ".repeat(100_000)}`,
    ])
      withoutStyling(text);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
