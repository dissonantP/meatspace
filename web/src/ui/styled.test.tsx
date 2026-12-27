import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ImageLinksContext } from "./imageLinks";
import { Markdown } from "./Markdown";
import { styledText, withoutPartialTag } from "./styled";
import { filterStyle, type Ground } from "./styleFilter";

const draw = (text: string) => renderToStaticMarkup(<Markdown text={text} styled />);
const on = (under: Ground, style: string) => filterStyle(style, { under, back: "var(--bg)" }).style;
const page = (style: string) => on("page", style);

describe("a styled reply", () => {
  it("shows its HTML and CSS, with Markdown in it", () => {
    const html = draw('<div style="border-radius:8px;display:grid;font-family:Georgia">\n\n**Two** things\n\n</div>');
    expect(html).toContain("border-radius:8px;display:grid;font-family:Georgia");
    expect(html).toContain("<strong>Two</strong>");
    expect(html).toContain("ms-say");
  });

  it("is only one where it's asked for, and an ordinary reply is drawn as before", () => {
    expect(renderToStaticMarkup(<Markdown text="<b>x</b>" />)).toContain("&lt;b&gt;");
    expect(draw("**x**")).toBe(renderToStaticMarkup(<Markdown text="**x**" />));
  });

  it("runs and loads nothing", () => {
    const html = draw(
      [
        "<b>x</b>",
        "<script>alert(1)</script>",
        '<b onclick="alert(1)" onmouseover=alert(1)>y</b>',
        '<img src="https://evil.example/a.png" onerror="alert(1)">',
        '<iframe src="https://evil.example"></iframe>',
        "<style>*{display:none}</style>",
        '<a href="javascript:alert(1)">z</a>',
        '<div style="background:url(https://evil.example/b)">w</div>',
        "<svg><b>v</b></svg>",
        "<form><input name=q><button>Allow</button></form>",
      ].join("\n\n"),
    );
    expect(html).not.toMatch(/<(script|img|iframe|style|svg|form|button|input)\b/);
    expect(html).not.toMatch(/<[^>]*(onclick|onmouseover|onerror|javascript:|url\()/);
  });

  it("shows a picture as a link, so the address isn't fetched", () => {
    expect(draw("<b>x</b> ![pic](https://evil.example/a.png)")).toContain('<a href="https://evil.example/a.png"');
  });

  it("can't use the App's classes, ids or data", () => {
    const html = draw('<div id="root" class="ms-card ok ms-dialog" data-x="1" role="dialog">x</div>');
    expect(html).toContain('<div class="ms-say-ok">x</div>');
  });

  it("keeps text that only looks like a tag, inside a tag too", () => {
    const html = draw("<b>Set <your-id></b> in Map<K, V>\n\n<div>\nuse <name> here\n</div>");
    for (const text of ["&lt;your-id&gt;", "Map&lt;K, V&gt;", "&lt;name&gt;"]) expect(html).toContain(text);
  });

  it("keeps footnotes, task lists and code blocks", () => {
    const html = draw('<b>x</b>[^1]\n\n- [x] done\n\n```ts\nconst a = "<b>";\n```\n\n[^1]: note');
    expect(html).toContain('id="user-content-fn-1"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('class="language-ts"');
    expect(html).toContain("&lt;b&gt;");
  });

  it("leaves a link's look alone, however it's wrapped", () => {
    const html = draw('<a href="https://x.example" style="color:red" class="ok"><span style="color:red">x</span></a>');
    expect(html).toContain('<a href="https://x.example" target="_blank" rel="noreferrer"><span>x</span></a>');
  });

  it("keeps a link's surroundings from hiding it, however the property is spelled", () => {
    for (const style of ["opa/**/city:0.7", "text-deco/**/ration:line-through", "text-deco/**/ration-thickness:30px"])
      expect(draw(`<div style="${style}">a <a href="https://x.example">b</a></div>`)).toContain('ms-say"><div>a <a');
  });

  it("makes a link a run of text, and one with nothing to see no link", () => {
    const link = (inner: string) => draw(`<div><a href="https://x.example">${inner}</a></div>`);
    expect(link('<div style="height:90px">one</div><div>two</div>')).toContain(
      'rel="noreferrer"><span>one</span><br/><span>two</span></a>',
    );
    for (const inner of ["", "<div><br></div>", "<b>&nbsp;&#x200b;&#x2800;&#x3164;</b>", "<hr>"])
      expect(link(inner)).not.toContain("<a ");
  });

  it("has no hidden text, not even by Markdown's own class for it", () => {
    const html = draw('<h2 class="sr-only">hidden</h2>\n\n<b>x</b>[^1]\n\n[^1]: note');
    expect(html).not.toContain("sr-only");
    expect(html).not.toContain("Footnotes");
  });

  it("gives a link a color that's read on the background it's on", () => {
    expect(draw('<div style="background:#fff">[a](https://x.example)</div>')).toContain("--say-link:oklch(from #fff");
    expect(draw('<mark style="background:#ff000033">x</mark>')).toContain("color:inherit;--say-link:inherit");
  });

  it("draws a bar with nothing in it at its own height, but never cuts text off", () => {
    expect(draw('<div style="height:8px"><div style="height:8px"></div></div>')).not.toContain("min-height");
    expect(draw('<div style="height:8px"><div>x</div></div>')).toContain("min-height:8px");
    // What sticks out of it is cut off rather than drawn over what follows.
    expect(draw('<div style="height:1px;overflow:visible"><div style="height:40px"></div></div>')).toContain(
      "height:1px;overflow:hidden",
    );
    expect(draw(`<ul style="height:0px"><li style="list-style-type:'x'"></li></ul>`)).toContain("min-height:0px");
  });

  it("fades only once, however it's nested", () => {
    const html = draw('<div style="opacity:.1"><p style="opacity:.1"><b style="opacity:.1">x</b></p></div>');
    expect(html.match(/opacity:0\.6/g)).toHaveLength(1);
  });

  it("draws nothing over a link, and no line that hides which part is one", () => {
    const styles = "opacity:.9;text-decoration:line-through;text-decoration-thickness:30px";
    expect(draw(`<div style="${styles}"><b><a href="https://x.example">a</a></b></div>`)).not.toMatch(
      /opacity|decoration/,
    );
    expect(draw(`<div style="${styles}">a</div>`)).toContain("text-decoration-thickness:30px");
  });

  it("gives a link a flat background, also on a gradient", () => {
    const stops = `${"#000 0px,".repeat(8)}#fff 0px`;
    expect(draw(`<div style="background:linear-gradient(${stops})"><a href="https://x.example">a</a></div>`)).toMatch(
      /--say-back:color-mix\(/,
    );
  });

  it("stops tints from adding up", () => {
    const html = draw(`${'<div style="background:#ff000033">'.repeat(9)}x`);
    expect(html.match(/background-color/g)).toHaveLength(2);
  });

  it("links the file paths in it, but not in code", () => {
    const links = {
      space: "s",
      pathOf: () => undefined,
      open: () => undefined,
      fileOf: (raw: string) => (raw === "server/x.ts" ? raw : undefined),
      openFile: () => undefined,
      check: () => undefined,
    };
    const html = renderToStaticMarkup(
      <ImageLinksContext.Provider value={links}>
        <Markdown text={"<div>See server/x.ts</div>\n\n```\nserver/x.ts\n```"} styled />
      </ImageLinksContext.Provider>,
    );
    expect(html.match(/ms-imagelink file/g)).toHaveLength(1);
  });

  it("nested thousands deep still shows its text", () => {
    expect(draw(`${"<div>".repeat(3000)}deep`)).toContain("deep");
    expect(draw(`${"<div>".repeat(250)}deep`)).toContain("deep");
    expect(draw(`${"<div>".repeat(250)}deep`).split("<div").length).toBeLessThan(70);
  });
});

describe("a reply still coming in", () => {
  it("leaves out the tag at its end until it's whole", () => {
    for (const end of ["<", "<sp", "<span", '<span style="col', "</", "</spa"])
      expect(withoutPartialTag(`Hi ${end}`)).toBe("Hi ");
    expect(withoutPartialTag("a <")).toBe("a ");
    for (const text of ["a < b", "<your-id", "Map<K", "`<b", "```\n<div", "<b>x</b>"])
      expect(withoutPartialTag(text)).toBe(text);
  });

  it("keeps all of its text once it's whole", () => {
    expect(styledText("<b>x</b> a <b", false).shown).toBe("<b>x</b> a <b");
    expect(styledText("<b>x</b> a <b", true).shown).toBe("<b>x</b> a ");
  });

  it("goes without its styling if it's too big to draw", () => {
    expect(styledText("<b>x</b>".repeat(2000), false)).toEqual({ shown: "x".repeat(2000), html: false });
    expect(styledText(`<b>x</b>${"y".repeat(70_000)}`, false).html).toBe(false);
  });
});

describe("a style", () => {
  it("can't move, cover or hide anything", () => {
    for (const style of [
      "position:fixed;inset:0;z-index:99",
      "transform:scale(9)",
      "margin-top:-40px",
      "margin:0 0 0 -1em",
      "display:none",
      "display:contents",
      "visibility:hidden",
      "cursor:pointer",
      "animation:x 1s",
      "content:'x'",
      "--fg:red",
      "all:unset",
    ])
      expect(page(style)).toBe("");
  });

  it("loads nothing and hides nothing in escapes or comments", () => {
    for (const value of [
      "url(https://evil.example)",
      "URL(//evil.example)",
      "image-set('x' 1x)",
      "u\\72l(//evil.example)",
      "var(--secret)",
      "var(--fg, url(//evil.example))",
      "attr(title)",
      "env(x)",
    ])
      for (const property of ["background", "background-image", "font-family", "list-style-type", "border"])
        expect(page(`${property}:${value}`)).toBe("");
  });

  it("keeps sizes and counts within bounds", () => {
    for (const style of [
      "width:99999px",
      "width:900EM",
      "width:1e9px",
      "width:1E9PX",
      "width:100vw",
      "padding:100vh",
      "grid-template-columns:repeat(9999,1fr)",
      "grid-row:5000",
      "font-size:larger",
      "line-height:0",
      "line-height:900px",
      "width:calc(1px * 99999)",
      "width:calc(100% + 1001px)",
      "padding:calc(1px + 1px)",
      "margin-top:max(0px - 500px)",
      "width:max(1000px * 1000 * 1000)",
      "width:max(1000px / 0.001)",
      "grid-template-columns:repeat(max(24 * 24 * 24), 1px)",
      "padding:clamp(0px, 1000px * 1000, 99px)",
      "font-size:900px, max(900px",
      "font-size:900px, 1px",
      "width:(1px",
      "width:1px)",
      'font-family:"abc',
      "text-underline-offset:900px",
      "letter-spacing:-1000px",
      "text-shadow:0 900px red",
      "margin-top:linear-gradient(-5px)",
      "aspect-ratio:0.00001",
      "aspect-ratio:1 / 0",
      "aspect-ratio:1 / 24",
    ])
      expect(page(style)).toBe("");
    expect(page("height:80px")).toBe("min-height: 80px");
    expect(page("opacity:0")).toBe("opacity: 0.6");
    expect(page("border-radius:9999px")).toBe("border-radius: 1000px");
    expect(page("min-width:0")).toBe("min-width: min(0px, 100%)");
    expect(page("max-width:900px")).toBe("max-width: min(900px, 100%)");
    expect(page("font-size:30em")).toBe("font-size: clamp(calc(0.7 * var(--u)), 30em, calc(6 * var(--u)))");
  });

  it("leaves ordinary looks as they are", () => {
    for (const style of [
      "display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px",
      "border: 1px solid #34342f; border-radius: 10px; padding: 0.5em 1em",
      "letter-spacing: -0.02em; text-transform: uppercase; font-weight: 700",
      'font-family: "Courier New", monospace',
      "box-shadow: 0 -2px 8px rgba(0, 0, 0, 0.4)",
      "border-left: 3px solid var(--sc-red)",
      "width: calc(100% - 20px); flex: 1; line-height: 1",
      "aspect-ratio: 16 / 9; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.4); grid-column: 1 / -1; list-style: none",
      "outline: 1px solid oklab(0.5 -0.1 0.1); table-layout: fixed; padding: 6pt",
    ])
      expect(page(style)).toBe(style);
    expect(page("font: italic 700 14px/1.4 Georgia, serif")).toBe(
      "font-style: italic; font-weight: 700; font-size: clamp(calc(0.7 * var(--u)), 14px, calc(6 * var(--u))); line-height: 1.4; font-family: Georgia, serif",
    );
  });

  it("keeps text readable on what it's on", () => {
    expect(page("color:navy")).toContain("light-dark(");
    expect(page("color:transparent")).toBe("");
    // Its own background with no text color gets black or white; with one, the agent's own.
    expect(page("background:#fff")).toMatch(
      /^background-color: #fff; --say-back: #fff; --say-link: .*; color: oklch\(from #fff clamp/,
    );
    expect(page("background:#fff;color:#123")).toMatch(/^background-color: #fff; .*; color: #123$/);
    // A scheme's color differs between schemes, so a fixed text color could vanish on it.
    expect(page("background:var(--accent);color:#123")).not.toContain("color: #123");
    expect(on("own", "color:var(--muted)")).toBe("");
    expect(filterStyle("background:var(--panel)", { under: "own", back: "#123" })).toMatchObject({
      style: "background-color: var(--panel); color: var(--fg); --say-back: var(--panel); --say-link: var(--link)",
      ground: "page",
      faded: false,
    });
    expect(filterStyle("background:#ff000033", { under: "page", back: "var(--bg)" }).ground).toBe("page");
    expect(page("background:linear-gradient(90deg, #123, #456)")).toContain("background-image: linear-gradient(");
  });

  it("can't make text see-through, whatever way the color is written", () => {
    for (const color of ["rgba(0,0,0,0)", "#0000", "rgb(0 0 0 / 0)", "color-mix(in srgb, red 1%, transparent)"])
      expect(on("own", `color:${color}`)).toBe(`color: oklch(from ${color} l c h / 1)`);
    expect(page("background:currentcolor")).toBe("");
    expect(page("background:color-mix(in srgb, currentcolor 50%, red)")).toBe("");
  });

  it("takes a see-through background for a tint, and one nearly solid for solid", () => {
    const ground = (value: string) => filterStyle(`background:${value}`, { under: "page", back: "var(--bg)" }).ground;
    for (const value of [
      "rgba(255,0,0,.2)",
      "rgb(255 0 0 / 20%)",
      "#f003",
      "color-mix(in srgb, var(--ok) 20%, transparent)",
      "color-mix(in srgb, rgb(255 0 0 / 0.1), red)",
      "linear-gradient(90deg, #ff000033, transparent)",
      "linear-gradient(var(--panel), red)",
    ])
      expect([value, ground(value)]).toEqual([value, "page"]);
    for (const value of ["rgba(255,0,0,.95)", "#ff0000ff", "color-mix(in oklab, red 10%, blue 10%)"])
      expect([value, ground(value)]).toEqual([value, "own"]);
    expect(ground("color-mix(in oklab, var(--ok), black)")).toBe("scheme");
    expect(page("background:color-mix(in oklab, red 10%, blue 10%)")).toContain("l c h / 1)");
  });

  it("reads a gradient's text color off all of it, and leaves out one that covers only a part", () => {
    expect(page("background:linear-gradient(90deg, #123, #fff)")).toContain("color-mix(in oklab, #123 50%, #fff)");
    expect(page("background:linear-gradient(red, blue) 0 0 / 5px 5px no-repeat")).toBe("");
  });
});

describe("Markdown in a box without blank lines", () => {
  it("shows its links, bold and code", () => {
    const html = draw('<div style="padding:8px">Done.<br>[Compact board](/s/abc) is **on** it, see `a.txt`. </div>');
    expect(html).toContain('href="/s/abc"');
    expect(html).not.toContain("[Compact board]");
    expect(html).toContain("<strong>on</strong>");
    expect(html).toContain("<code>a.txt</code>");
    expect(html).toContain('style="padding:8px"');
  });

  it("does so over several lines, indented and in nested boxes, without making blocks of them", () => {
    const html = draw("<div>\n    <b>One</b>\n    <span>[two](https://example.com)</span>\n- three\n</div>");
    expect(html).toContain('href="https://example.com"');
    expect(html).not.toMatch(/<(pre|ul|li|p)\b/);
    expect(html).toContain("- three");
  });

  it("adds no spaces between the pieces", () => {
    const html = draw("<div>**a**b [x](/s/abc). d`e`</div>");
    expect(html.replace(/<[^>]*>/g, "")).toBe("ab x. de");
  });

  it("keeps a link written as HTML, and adds no line breaks", () => {
    const html = draw('<div>  \n<a href="/s/abc">www.example.com</a> **b**  \n</div>');
    expect(html).toContain('href="/s/abc"');
    expect(html).not.toContain('href="http://www.example.com"');
    expect(html).not.toContain("<br");
  });

  it("keeps the spaces around code and links, and emphasis around a link", () => {
    const html = draw('<div>**x** <code>y</code> z <a href="/s/a">this</a> now **<a href="/s/b">b</a>**</div>');
    expect(html.replace(/<[^>]*>/g, "")).toBe("x y z this now b");
    expect(html).toContain("<strong><a ");
  });

  it("shows tags that aren't markup as text", () => {
    const html = draw("<div>**b** <script>x</script> Array<T> <your-id></div>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("Array&lt;T&gt;");
    expect(html).toContain("&lt;your-id&gt;");
  });

  it("leaves code and preformatted text as written", () => {
    const html = draw("<div><code>**a** [b](c)</code> <pre>\n**d**\n[e](f)\n</pre> **g**</div>");
    expect(html).toContain("<code>**a** [b](c)</code>");
    expect(html).toContain("**d**\n[e](f)");
    expect(html).toContain("<strong>g</strong>");
    expect(html).not.toContain("<a ");
  });

  it("keeps out what's kept out, unsafe addresses too", () => {
    const html = draw(
      [
        '<div onclick="x()">[a](javascript:alert(1)) <javascript:alert(2)> [b](data:text/html,x)',
        "![c](javascript:alert(3)) <script>**alert(4)**</script> <iframe src=x></iframe>",
        '<a href="javascript:alert(5)">**d**</a> [e](&#106;avascript:alert(6))</div>',
      ].join("\n"),
    );
    expect(html).not.toMatch(/<(script|iframe|img)\b/);
    expect(html).not.toMatch(/<[^>]*(onclick|javascript:|data:)/);
  });

  it("shows a box that's still coming in, cut anywhere", () => {
    const full = '<div style="padding:8px">**Bold** [link](/s/abc) <code>x*y</code></div>';
    for (let n = 0; n <= full.length; n++) {
      const html = renderToStaticMarkup(<Markdown text={full.slice(0, n)} styled streaming />);
      expect(html).not.toContain("&lt;div");
      expect(html).not.toContain("&lt;/");
    }
  });
});
