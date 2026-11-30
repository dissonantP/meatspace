import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ImageLinksContext } from "./imageLinks";
import { Markdown } from "./Markdown";

test("links open in a new tab; an unsafe one is plain text", () => {
  expect(renderToStaticMarkup(<Markdown text="[ok](https://example.com)" />)).toContain(
    '<a href="https://example.com" target="_blank" rel="noreferrer">ok</a>',
  );
  expect(renderToStaticMarkup(<Markdown text="[bad](javascript:alert(1))" />)).toContain("<span>bad</span>");
});

test("a link to a space is an in-app link; other paths still open in a new tab", () => {
  expect(renderToStaticMarkup(<Markdown text="[Docs](/s/abc-123)" />)).toContain('<a href="/s/abc-123">Docs</a>');
  expect(renderToStaticMarkup(<Markdown text="[x](/admin)" />)).toContain('target="_blank"');
  expect(renderToStaticMarkup(<Markdown text="[x](//evil.com/s/a)" />)).toContain('target="_blank"');
});

test("inside an image viewer, image paths in code, links and plain text open the image; others are untouched", () => {
  const links = {
    space: "s",
    pathOf: (raw: string) => (/\.png$/.test(raw) && !raw.startsWith("http") ? raw.replace(/^\.\//, "") : undefined),
    open: () => undefined,
  };
  const html = renderToStaticMarkup(
    <ImageLinksContext.Provider value={links}>
      <Markdown text={"See `./a.png` and .attachments/b.png and [c](c.png) and https://x.com/d.png and `x.ts`"} />
    </ImageLinksContext.Provider>,
  );
  expect(html.match(/class="ms-imagelink"/g)).toHaveLength(3);
  expect(html).toContain('title="a.png"');
  expect(html).toContain('title=".attachments/b.png"');
  expect(html).toContain('title="c.png"');
  expect(html).toContain('href="https://x.com/d.png"');
  expect(html).toContain("<code>x.ts</code>");
});
