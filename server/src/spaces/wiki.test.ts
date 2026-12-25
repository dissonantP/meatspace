import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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
