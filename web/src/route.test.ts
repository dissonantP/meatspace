import { describe, expect, it } from "vitest";
import { type FilesPlace, href, navAt, parse, type Route } from "./route";

describe("routes", () => {
  const routes: Route[] = [
    { view: "home" },
    { view: "space", space: "web-ui" },
    { view: "admin" },
    { view: "admin", section: "roles" },
    { view: "debug" },
    { view: "space", space: "web-ui", tab: "settings" },
    { view: "home", nav: { mode: "columns" } },
    { view: "home", nav: { mode: "columns", root: "r1" } },
    { view: "space", space: "web-ui", tab: "subspaces" },
    { view: "space", space: "web-ui", tab: "subspaces", nav: { mode: "columns", root: "a b" } },
    { view: "space", space: "web-ui", tab: "terminals" },
    { view: "space", space: "web-ui", tab: "terminals", terminal: "remote/t3", nav: { mode: "columns" } },
  ];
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
  it("put the navigator's place in the query", () => {
    expect(href({ view: "space", space: "s", tab: "subspaces", nav: { mode: "columns", root: "r" } })).toBe(
      "/s/s/subspaces?mode=columns&root=r",
    );
    expect(parse("/s/s?mode=nope&root=r")).toEqual({ view: "space", space: "s" });
  });
  it("write Home as the navigator's root as no root", () => {
    expect(navAt("columns", "home")).toEqual({ mode: "columns" });
    expect(parse("/s/s?mode=columns&root=home")).toEqual({ view: "space", space: "s", nav: { mode: "columns" } });
  });
  it("send anything unknown home", () => {
    expect(parse("/nope")).toEqual({ view: "home" });
  });
});
