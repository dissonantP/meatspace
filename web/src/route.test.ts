import { describe, expect, it } from "vitest";
import { appRoute, type FilesPlace, href, parse, type Route, sitePageOf, siteRoute } from "./route";

describe("routes", () => {
  const routes: Route[] = [
    { view: "home" },
    { view: "space", space: "web-ui" },
    { view: "space", space: "web-ui", embed: true },
    { view: "admin" },
    { view: "admin", section: "roles" },
    { view: "debug" },
    { view: "space", space: "web-ui", tab: "settings" },
    { view: "tracker" },
    { view: "tracker", space: "web-ui", nav: { mode: "pinned" } },
    { view: "daily" },
    { view: "daily", day: "2026-12-24", nav: { mode: "pinned" } },
    { view: "home", nav: { mode: "folders" } },
    { view: "home", nav: { mode: "pinned" } },
    { view: "space", space: "web-ui", tab: "subspaces" },
    { view: "space", space: "web-ui", tab: "subspaces", nav: { mode: "pinned" } },
    { view: "space", space: "web-ui", tab: "terminals" },
    { view: "space", space: "web-ui", tab: "terminals", terminal: "remote/t3", nav: { mode: "folders" } },
  ];
  it("take an address of a page that moved to the page its content went to", () => {
    expect(parse("/admin/app")).toEqual({ view: "admin", section: "appearance" });
    expect(parse("/admin/account")).toEqual({ view: "admin", section: "general" });
    expect(parse("/admin/spaces-folder")).toEqual({ view: "admin", section: "general" });
    expect(parse("/admin/allowed-folders/x")).toEqual({ view: "admin", section: "general", item: "x" });
    expect(parse("/admin/sharing")).toEqual({ view: "admin", section: "overview" });
    for (const kept of ["tasks", "workflows", "reporting", "hosts", "agent-clis"])
      expect(parse(`/admin/${kept}`)).toEqual({ view: "admin", section: kept });
  });
  it("read back what they write", () => {
    for (const r of routes) expect(parse(href(r))).toEqual(r);
  });
  it("put the Files tab's view and open doc or folder after files", () => {
    const files = (f: FilesPlace): Route => ({ view: "space", space: "s", tab: "files", files: f });
    expect(href(files({ view: "docs", doc: "a b/c" }))).toBe("/s/s/files/d/a%20b/c");
    expect(href(files({ view: "docs", folder: "notes" }))).toBe("/s/s/files/f/notes");
    expect(href(files({ view: "all" }))).toBe("/s/s/files");
    expect(href(files({ view: "all", file: ".github/ci #1.yml" }))).toBe("/s/s/files/all/.github/ci%20%231.yml");
    expect(href(files({ view: "docs" }))).toBe("/s/s/files/docs");
    for (const f of [
      { view: "docs", doc: "a b/c" },
      { view: "docs", folder: "x/y" },
      { view: "docs" },
      { view: "all", file: "src/a.ts" },
      { view: "site" },
      { view: "site", file: "site/handlers/go.js" },
    ] as FilesPlace[])
      expect(parse(href(files(f)))).toEqual(files(f));
    expect(parse("/s/s/files")).toEqual({ view: "space", space: "s", tab: "files" });
  });
  it("put the open workflow after tasks", () => {
    const r: Route = { view: "space", space: "s", tab: "tasks", workflow: "a b" };
    expect(href(r)).toBe("/s/s/tasks/a%20b");
    expect(parse(href(r))).toEqual(r);
    expect(href({ ...r, tab: "chat" })).toBe("/s/s/chat");
  });
  it("put the navigator's mode in the query", () => {
    expect(href({ view: "space", space: "s", tab: "subspaces", nav: { mode: "pinned" } })).toBe(
      "/s/s/subspaces?mode=pinned",
    );
    expect(parse("/s/s?mode=nope")).toEqual({ view: "space", space: "s" });
  });
  it("ignore the removed Columns mode and root", () => {
    expect(parse("/s/s?mode=columns&root=r")).toEqual({ view: "space", space: "s" });
  });
  it("send anything unknown home", () => {
    expect(parse("/nope")).toEqual({ view: "home" });
    expect(parse("/daily/2026-13-40")).toEqual({ view: "daily" });
  });
});

describe("links in a chat", () => {
  it("lead to the App's own places, and nowhere else in it", () => {
    for (const link of ["/s/s1", "/linked/l1/s1", "/linked/l1/s1/tracker", "/tracker", "/daily/2026-01-02", "/admin"])
      expect(href(appRoute(link) as Route), link).toBe(link);
    expect(appRoute("/admin/links/other")).toEqual({ view: "admin", section: "links", item: "other" });
    for (const link of ["/linked/l1", "/linked", "/administer", "/debug", "/home/a/file", "https://x.example/s/s1"])
      expect(appRoute(link), link).toBeUndefined();
  });
});

describe("Site links", () => {
  const site = (page: string): Route => ({ view: "space", space: "s1", tab: "site", page });

  it("open the space's Site tab on the page, which the address keeps", () => {
    for (const [link, page] of [
      ["/site/s1/", "index.html"],
      ["/site/s1", "index.html"],
      ["/site/s1/notes/", "notes/index.html"],
      ["/site/s1/a%20b.html", "a%20b.html"],
      ["/site/s1/p.html?x=1&mode=y#top", "p.html?x=1&mode=y#top"],
      ["/site/s1/#top", "index.html#top"],
      ["https://app.example/site/s1/p.html", "p.html"],
    ] as const) {
      const to = siteRoute(link, "https://app.example");
      expect(to, link).toEqual(site(page));
      expect(parse(href(site(page))), link).toEqual(site(page));
    }
    const pinned: Route = { view: "space", space: "s1", tab: "site", page: "p.html?q=1", nav: { mode: "pinned" } };
    expect(parse(href(pinned))).toEqual(pinned);
    expect(href({ view: "space", space: "s1", tab: "chat", page: "p.html" })).toBe("/s/s1/chat");
  });

  it("leave other links alone", () => {
    for (const link of [
      "/s/s1/site",
      "/site/",
      "site/s1/p.html",
      "//evil.example/site/s1/",
      "https://evil.example/site/s1/",
      "/site/s1/../../api/x",
      "/site/s1/%2e%2e/%2e%2e/api",
    ])
      expect(siteRoute(link, "https://app.example"), link).toBeUndefined();
  });

  it("never lead the frame out of the space's own site", () => {
    for (const page of [
      "../other/",
      "%2e%2e/%2e%2e/api/x",
      "..%2f..%2fapi",
      "..\\..\\api",
      "a/..%5C..%5Capi",
      ".\t./.\t./api",
    ])
      expect(sitePageOf("s1", page), page).toBeUndefined();
    for (const page of [
      "handlers/x",
      "%68andlers/x",
      "h%61ndlers/x?a=1",
      "commands/build",
      "a/../handlers/x",
      "handlers",
    ])
      expect(sitePageOf("s1", page), page).toBeUndefined();
    expect(sitePageOf("s1", "handlers.html")).toBe("handlers.html");
    expect(sitePageOf("s1", "//evil.example/x")).toBe("//evil.example/x");
    expect(sitePageOf("s1", "https://evil.example/")).toBe("https://evil.example/index.html");
  });
});
