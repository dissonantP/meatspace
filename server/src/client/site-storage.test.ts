import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { type Change, SiteStorage, withStorage } from "./site-storage";

const folder = () => join(mkdtempSync(join(tmpdir(), "meatspace-storage-")), "site-storage");
const change = (seq: number, changes: Change["changes"], clear = false) => ({ page: "p", seq, clear, changes });

test("localStorage is kept in an owner-only file for each space; sessionStorage for each tab of it, in memory", () => {
  const dir = folder();
  const storage = new SiteStorage(() => dir);
  storage.change({ space: "one" }, change(1, [["__proto__", "x"]]));
  storage.change({ space: "one", tab: "t" }, change(1, [["a", "1"]]));
  expect(statSync(join(dir, "one.json")).mode & 0o777).toBe(0o600);

  const again = new SiteStorage(() => dir);
  expect(again.read({ space: "one" }).items).toEqual([["__proto__", "x"]]);
  expect(again.read({ space: "two" }).items).toEqual([]);
  expect(again.read({ space: "one", tab: "t" }).items).toEqual([]);
  // The same tab's name, in another Site.
  expect(storage.read({ space: "two", tab: "t" }).items).toEqual([]);
});

test("a change overtaken by a later one from its page is passed over, and more than it holds is refused", () => {
  const storage = new SiteStorage(folder);
  const name = { space: "one", tab: "t" };
  storage.change(name, change(2, [["a", "new"]]));
  storage.change(name, change(1, [["a", "old"]]));
  expect(storage.read(name).items).toEqual([["a", "new"]]);
  expect(() => storage.change(name, change(3, [["b", "x".repeat(5_000_000)]]))).toThrow("full");
  storage.change(name, change(4, [], true));
  expect(storage.read(name).items).toEqual([]);
});

test("the script goes before all that runs, only in a page that's shown, and finds its way from a sub-page", async () => {
  const html = "<!-- <head> -->\n<!doctype html>\n<head><script>localStorage</script>";
  const answer = () => new Response(html, { headers: { "content-type": "text/html" } });
  const shown = await (await withStorage(answer(), "a/b/?q=/", "iframe")).text();
  expect(shown).toBe(
    '<!-- <head> -->\n<!doctype html>\n<script src="../../.meatspace/storage.js"></script><head><script>localStorage</script>',
  );
  expect(await (await withStorage(answer(), "", undefined)).text()).toContain('src=".meatspace/storage.js"');
  expect(await (await withStorage(answer(), "", "empty")).text()).toBe(html);
});
