import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { Space } from "../spaces/spaces";
import { SiteTab } from "./SiteTab";

test("a Site on another machine opens on the page a link asked for, never outside it", () => {
  const space = { id: "s1", name: "S", host: "other", siteFolder: "site" } as Space;
  const show = (page?: string) => renderToStaticMarkup(<SiteTab space={space} page={page} onCreated={() => {}} />);
  expect(show("a/p.html#top")).toContain('src="/site/s1/a/p.html#top"');
  expect(show()).toContain('src="/site/s1/"');
  expect(show()).toContain('sandbox="allow-scripts ');
  expect(show()).not.toContain("allow-same-origin");
  expect(show("../s2/")).toContain('src="/site/s1/"');
});
