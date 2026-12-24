import { describe, expect, it } from "vitest";
import { type FilesPlace, href, parse, type Route } from "./route";

describe("routes", () => {
  const routes: Route[] = [
    { view: "home" },
    { view: "space", space: "web-ui" },
    { view: "space", space: "web-ui", embed: true },
    { view: "admin" },
    { view: "admin", section: "roles" },
    { view: "debug" },
    { view: "space", space: "web-ui", tab: "settings" },
    { view: "home", nav: { mode: "folders" } },
    { view: "home", nav: { mode: "pinned" } },
    { view: "space", space: "web-ui", tab: "subspaces" },
    { view: "space", space: "web-ui", tab: "subspaces", nav: { mode: "pinned" } },
    { view: "space", space: "web-ui", tab: "terminals" },
    { view: "space", space: "web-ui", tab: "terminals", terminal: "remote/t3", nav: { mode: "folders" } },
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
  });
});
