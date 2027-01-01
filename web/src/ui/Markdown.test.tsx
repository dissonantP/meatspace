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

test("a link to a space is an in-app link; a path that isn't a known file is plain text, never a dead link", () => {
  expect(renderToStaticMarkup(<Markdown text="[Docs](/s/abc-123)" />)).toContain('<a href="/s/abc-123">Docs</a>');
  expect(renderToStaticMarkup(<Markdown text="[x](/a/file)" />)).toContain("<span>x</span>");
  expect(renderToStaticMarkup(<Markdown text="[topics.txt](topics.txt)" />)).toContain("<span>topics.txt</span>");
  expect(renderToStaticMarkup(<Markdown text="[x](//evil.com/s/a)" />)).toContain('target="_blank"');
});

test("a link to another place in the App is an in-app link; one that only starts like it is plain text", () => {
  for (const href of ["/tracker", "/tracker/abc-123", "/linked/l1/abc-123", "/admin/links/other"])
    expect(renderToStaticMarkup(<Markdown text={`[t](${href})`} />)).toContain(`<a href="${href}">t</a>`);
  expect(renderToStaticMarkup(<Markdown text="[t](/trackers)" />)).toContain("<span>t</span>");
});

test("a link to a Site page opens the space's Site tab on it; a /site/ path naming no space is plain text", () => {
  for (const [href, to] of [
    ["/site/abc-123/", "/s/abc-123/site/index.html"],
    ["/site/abc-123", "/s/abc-123/site/index.html"],
    ["/site/abc-123/a/page.html?x=1#top", "/s/abc-123/site/a/page.html?at=%3Fx%3D1%23top"],
  ])
    expect(renderToStaticMarkup(<Markdown text={`[p](${href})`} />)).toContain(`<a href="${to}">p</a>`);
  for (const href of ["/site", "/site/", "/site/a.b/page.html", "site/abc/page.html", "/site/abc/..%2f..%2fapi"])
    expect(renderToStaticMarkup(<Markdown text={`[p](${href})`} />)).toContain("<span>p</span>");
});

test("inside an image viewer, image paths in code, links and plain text open the image; others are untouched", () => {
  const links = {
    space: "s",
    pathOf: (raw: string) => (/\.png$/.test(raw) && !raw.startsWith("http") ? raw.replace(/^\.\//, "") : undefined),
    open: () => undefined,
    fileOf: () => undefined,
    openFile: () => undefined,
    check: () => undefined,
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

test("a path to an existing file opens it in the Files tab, line number dropped; one that doesn't exist stays text", () => {
  const opened: string[] = [];
  const links = {
    space: "s",
    pathOf: () => undefined,
    open: () => undefined,
    fileOf: (raw: string) => (raw.startsWith("server/x.ts") ? "server/x.ts" : undefined),
    openFile: (p: string) => opened.push(p),
    check: () => undefined,
  };
  const html = renderToStaticMarkup(
    <ImageLinksContext.Provider value={links}>
      <Markdown text={"See server/x.ts:42 and `server/x.ts` and [y](server/x.ts) and no/such.ts"} />
    </ImageLinksContext.Provider>,
  );
  expect(html.match(/class="ms-imagelink file"/g)).toHaveLength(3);
  expect(html).toContain("no/such.ts");
  expect(html).not.toContain('title="no/such.ts"');
});
