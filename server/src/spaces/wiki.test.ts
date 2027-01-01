import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { commandWork, type HostWork } from "../hosts/work";
import { SpaceFolders } from "./folders";
import { remoteFiles } from "./remote-files";
import { SpaceStore } from "./store";
import { Wiki, wikiLinksInMarkdown } from "./wiki";

test("links are found outside frontmatter and code, each with where its target is written", () => {
  const text = "---\nup: [[front]]\n---\nSee [[a/b|B]] and `[[code]]`.\n```\n[[fenced]]\n```\n[[ c#h ]]";
  const links = wikiLinksInMarkdown(text);
  expect(links.map((l) => l.target)).toEqual(["a/b", "c"]);
  expect(links.map((l) => text.slice(l.start, l.end))).toEqual(["a/b", " c"]);
});

test("a machine whose docs can't be read doesn't stop links being followed in other spaces", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wiki-"));
  const there = join(dir, "there");
  mkdirSync(there);
  writeFileSync(join(there, "far.md"), "[[one]]");
  const work: HostWork = {
    ...commandWork(["env"]),
    files: (root) => ({ ...remoteFiles(["env"], root), remote: { work, root } }),
    readDocs: async () => {
      throw new Error("too much");
    },
  };
  const store = new SpaceStore(dir, () => ({}));
  const folders = new SpaceFolders(store, {
    attachments: join(dir, "attachments"),
    root: () => join(dir, "spaces"),
    resolveFolder: (p: string) => p,
    checkHost: () => {},
    remote: () => ({ work, root: there }),
  });
  const here = store.create({ name: "Here" });
  const folder = folders.ensure(here.id);
  writeFileSync(join(folder, "one.md"), "");
  writeFileSync(join(folder, "two.md"), "[[one]]");
  store.create({ name: "Far", settings: { host: "box", folder: { kind: "existing", path: there } } });
  const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const wiki = new Wiki(store, folders);
  expect((await wiki.index()).map((s) => s.docs)).toEqual(expect.arrayContaining([["far"], ["one", "two"]]));
  expect(await wiki.linkedFrom(here.id, "one")).toEqual([expect.objectContaining({ space: here.id, doc: "two" })]);
  expect(said).toHaveBeenCalled();
  said.mockRestore();
});

test("a rename is seen by a call made while the folder is still being read again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wiki-"));
  const store = new SpaceStore(dir, () => ({}));
  const folders = new SpaceFolders(store, {
    attachments: join(dir, "attachments"),
    root: () => join(dir, "spaces"),
    resolveFolder: (p: string) => p,
    checkHost: () => {},
    remote: () => {
      throw new Error("no other host");
    },
  });
  const here = store.create({ name: "Here" });
  const folder = folders.ensure(here.id);
  writeFileSync(join(folder, "one.md"), "");
  writeFileSync(join(folder, "two.md"), "[[one]]");
  const wiki = new Wiki(store, folders);
  await wiki.index();
  renameSync(join(folder, "one.md"), join(folder, "new.md"));
  writeFileSync(join(folder, "two.md"), "[[new]]");
  // The watcher has told of it.
  await new Promise((r) => setTimeout(r, 100));
  const [, linking] = await Promise.all([wiki.index(), wiki.linkedFrom(here.id, "new")]);
  expect(linking).toEqual([expect.objectContaining({ doc: "two" })]);
});

test("a space renamed twice in a row leaves links on its last name", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wiki-"));
  const store = new SpaceStore(dir, () => ({}));
  const folders = new SpaceFolders(store, {
    attachments: join(dir, "attachments"),
    root: () => join(dir, "spaces"),
    resolveFolder: (p: string) => p,
    checkHost: () => {},
    remote: () => {
      throw new Error("no other host");
    },
  });
  // The linking space comes first, so nothing is read between the first rewrite and the second read of it.
  const other = store.create({ name: "Other" });
  const named = store.create({ name: "First" });
  writeFileSync(join(folders.ensure(named.id), "target.md"), "");
  const linking = join(folders.ensure(other.id), "linking.md");
  writeFileSync(linking, "[[First:target]]");
  const wiki = new Wiki(store, folders);
  await wiki.index();
  // As two requests do: the second comes once the first is answered, with its links still being rewritten.
  for (const name of ["Second", "Third"]) await wiki.keepLinksToSpaces(() => store.change(named.id, { name }));
  await vi.waitFor(() => expect(readFileSync(linking, "utf8")).toBe("[[Third:target]]"));
});
