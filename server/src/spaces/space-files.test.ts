import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ABSENT_VERSION } from "@meatspace/shared";
import { describe, expect, test } from "vitest";
import { HostError } from "../agents/host-exec";
import { FolderError } from "../agents/registry";
import { clientWork } from "../machines/testing";
import { versionOf } from "../version";
import { docTreesOn, readDocsOn, remoteFiles } from "./remote-files";
import { localFiles, readVersioned, type SpaceFiles, writeVersioned } from "./space-files";

// Every test runs on a folder here and on one "on another host", whose command prefix (`env`) runs
// its scripts here, and on one a client answers for, so all must behave the same.
const WITH_CLIENT = "on a machine with a client";
const kinds: [string, (root: string) => SpaceFiles][] = [
  ["here", localFiles],
  ["on another host", (root) => remoteFiles(["env"], root)],
  [WITH_CLIENT, (root) => clientWork([realpathSync(root)]).files(root)],
];

describe.each(kinds)("a space's files %s", (kind, filesOf) => {
  const make = () => {
    const root = mkdtempSync(join(tmpdir(), "meatspace-files-"));
    const put = (path: string, text = "") => {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    return { root, put, files: filesOf(root) };
  };

  test("the docs tree: docs and empty folders, without hidden ones, node_modules or symlinks", async () => {
    const { root, put, files } = make();
    put("plan.md", "# Plan");
    put("notes/a.md");
    put("notes/deep/b.md");
    put("src/code.ts");
    put("empty/.keep");
    mkdirSync(join(root, "blank"));
    put(".hidden/c.md");
    put("node_modules/pkg/d.md");
    put(".dot.md");
    symlinkSync(join(root, "plan.md"), join(root, "link.md"));
    symlinkSync(join(root, "notes"), join(root, "linked"));
    expect(await files.docTree()).toEqual({
      docs: ["notes/a", "notes/deep/b", "plan"],
      folders: ["blank", "notes", "notes/deep"],
    });
  });

  test("a folder it may not read is in the docs tree with nothing in it", async () => {
    const { root, put, files } = make();
    put("plan.md");
    put("locked/secret.md");
    chmodSync(join(root, "locked"), 0);
    try {
      expect(await files.docTree()).toEqual({ docs: ["plan"], folders: ["locked"] });
    } finally {
      chmodSync(join(root, "locked"), 0o755);
    }
  });

  test("docs are read and written, only over the version they were loaded at", async () => {
    const { root, files } = make();
    await expect(files.readDoc("plan")).rejects.toThrow("there's no doc plan");
    expect(await files.writeDoc("deep/plan", "one\n", ABSENT_VERSION)).toEqual({
      name: "deep/plan",
      text: "one\n",
      version: versionOf("one\n"),
    });
    await expect(files.writeDoc("deep/plan", "two", ABSENT_VERSION)).rejects.toThrow("has changed");
    await files.writeDoc("deep/plan", "twoé", versionOf("one\n"));
    expect((await files.readDoc("deep/plan")).text).toBe("twoé");
    expect(readFileSync(join(root, "deep/plan.md"), "utf8")).toBe("twoé");
    await expect(files.writeDoc("gone", "x", versionOf("x"))).rejects.toThrow("isn't there any more");
  });

  test("many docs are read at once, whatever is in them; one that's gone is empty", async () => {
    const { put, files } = make();
    put("a.md", "one\0two\n");
    put("deep/b.md", "\u00e9");
    expect(await files.readDocs(["a", "gone", "deep/b"])).toEqual(["one\0two\n", "", "\u00e9"]);
  });

  test("docs and docs folders are made, moved and deleted; what's taken is refused", async () => {
    const { root, put, files } = make();
    put("a.md", "a");
    put("b.md", "b");
    put("src/code.ts");
    await files.makeDocFolder("box");
    await expect(files.makeDocFolder("box")).rejects.toThrow("box is already there");
    await files.moveDoc("a", "box/a");
    await expect(files.moveDoc("b", "box/a")).rejects.toThrow("a is already in box");
    await expect(files.moveDoc("nope", "x")).rejects.toThrow("there's no");
    expect(await files.docFolderContents("box")).toEqual({ docs: 1, files: 1 });
    await files.moveDocFolder("box", "crate/box");
    await expect(files.moveDocFolder("crate", "crate/inner")).rejects.toThrow("can't go inside itself");
    await expect(files.moveDocFolder("src", "code")).rejects.toThrow("isn't a docs folder");
    expect((await files.docTree()).docs).toEqual(["b", "crate/box/a"]);
    await files.removeDoc("b");
    await expect(files.removeDoc("b")).rejects.toThrow("there's no doc b");
    await expect(files.removeDocFolder("src")).rejects.toThrow("isn't a docs folder");
    await files.removeDocFolder("crate");
    expect(await files.docTree()).toEqual({ docs: [], folders: [] });
    expect(readFileSync(join(root, "src/code.ts"), "utf8")).toBe("");
  });

  test("any file: listed folders first, read as text or bytes, written, and its kind", async () => {
    const { root, put, files } = make();
    put("z.txt", "zed");
    put(".env.example", "A=1");
    put("app/main.ts", "main");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff, 0x0a]);
    writeFileSync(join(root, "app/pic.png"), png);
    symlinkSync(join(root, "z.txt"), join(root, "link"));
    expect(await files.listFiles("")).toEqual([
      { name: "app", folder: true },
      { name: ".env.example", folder: false },
      { name: "link", folder: false },
      { name: "z.txt", folder: false },
    ]);
    expect(await files.listFiles("app")).toEqual([
      { name: "main.ts", folder: false },
      { name: "pic.png", folder: false },
    ]);
    const res = await files.fileResponse("app/pic.png", "GET", { "content-type": "image/png" });
    expect(res.headers.get("content-length")).toBe(String(png.length));
    expect(Buffer.from(await res.arrayBuffer())).toEqual(png);
    expect(await files.readText("z.txt")).toBe("zed");
    await files.writeText("data/new.json", "{}");
    expect(readFileSync(join(root, "data/new.json"), "utf8")).toBe("{}");
    expect(await files.kind("app")).toBe("folder");
    expect(await files.kind("z.txt")).toBe("file");
    expect(await files.kind("link")).toBe("other");
    expect(await files.kind("nope/deeper")).toBeUndefined();
    await files.makeFolder("made/here");
    await expect(files.makeFolder("made/here")).rejects.toThrow("already exists");
    if (kind === WITH_CLIENT) return;
    const copy = await files.onThisMachine("app");
    expect(readFileSync(join(copy.path, "main.ts"), "utf8")).toBe("main");
    copy.done();
  });

  test("any text file is read with its version and saved only over it", async () => {
    const { root, put, files } = make();
    put("site/index.html", "<h1>Hi</h1>");
    const loaded = await readVersioned(files, "site/index.html");
    expect(loaded).toEqual({ name: "site/index.html", text: "<h1>Hi</h1>", version: versionOf("<h1>Hi</h1>") });
    const saved = await writeVersioned(files, "site/index.html", "<h1>Yo</h1>", loaded.version);
    expect(readFileSync(join(root, "site/index.html"), "utf8")).toBe("<h1>Yo</h1>");
    await expect(writeVersioned(files, "site/index.html", "late", loaded.version)).rejects.toThrow("has changed");
    put("site/index.html", "edited elsewhere");
    await expect(writeVersioned(files, "site/index.html", "x", saved.version)).rejects.toThrow("has changed");
    await expect(writeVersioned(files, "gone/a.css", "x", saved.version)).rejects.toThrow("isn't there");
    expect(readFileSync(join(root, "site/index.html"), "utf8")).toBe("edited elsewhere");
  });

  test("a file that isn't UTF-8 text, or has a NUL in it, isn't read or saved as text; a byte order mark is kept", async () => {
    const { root, put, files } = make();
    writeFileSync(join(root, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    writeFileSync(join(root, "data.bin"), Buffer.from([0x61, 0, 0x62]));
    put("bom.css", "\uFEFFa {}");
    await expect(files.readText("latin1.txt")).rejects.toThrow("latin1.txt isn't text");
    await expect(files.readText("data.bin")).rejects.toThrow("data.bin isn't text");
    await expect(writeVersioned(files, "data.bin", "x", versionOf("a\0b"))).rejects.toThrow("isn't text");
    expect(readFileSync(join(root, "data.bin"))).toEqual(Buffer.from([0x61, 0, 0x62]));
    const bom = await readVersioned(files, "bom.css");
    await writeVersioned(files, "bom.css", `${bom.text}\n`, bom.version);
    expect(readFileSync(join(root, "bom.css"), "utf8")).toBe("\uFEFFa {}\n");
  });

  test("nothing outside the folder: no .., no absolute paths, never through a symlink", async () => {
    const { root, put, files } = make();
    const outside = mkdtempSync(join(tmpdir(), "meatspace-outside-"));
    writeFileSync(join(outside, "secret.md"), "secret");
    symlinkSync(outside, join(root, "out"));
    put("link-target.md", "x");
    symlinkSync(join(root, "link-target.md"), join(root, "link.md"));
    await expect(files.readDoc("out/secret")).rejects.toThrow();
    await expect(files.readDoc("link")).rejects.toThrow("isn't a plain file");
    await expect(files.writeText("out/new.txt", "x")).rejects.toThrow();
    await expect(files.readText("../secret.md")).rejects.toThrow();
    await expect(files.readText("/etc/passwd")).rejects.toThrow();
    await expect(files.listFiles("out")).rejects.toThrow();
    // Through a file, as if it were a folder: the same failure here and there, not the host's.
    put("plain", "x");
    await expect(files.listFiles("plain/x")).rejects.toThrow(FolderError);
    await expect(files.readText("plain/x")).rejects.toThrow(FolderError);
    await expect(files.docFolderContents("plain")).rejects.not.toBeInstanceOf(HostError);
    expect(readFileSync(join(root, "link-target.md"), "utf8")).toBe("x");
  });
});

test("the viewer reads a symlink that is the file itself, read-only; not through a symlinked folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "meatspace-files-"));
  const files = localFiles(root);
  const put = (path: string, text: string) => writeFileSync(join(root, path), text);
  const outside = mkdtempSync(join(tmpdir(), "meatspace-outside-"));
  writeFileSync(join(outside, "topics.txt"), "news");
  symlinkSync(join(outside, "topics.txt"), join(root, "topics.txt"));
  symlinkSync(outside, join(root, "out"));
  put("t.md", "doc");
  symlinkSync(join(root, "t.md"), join(root, "t-link.md"));
  await expect(files.readText("topics.txt")).rejects.toThrow("isn't a plain file");
  await expect(files.readText("topics.txt", true)).resolves.toBe("news");
  await expect(files.readDoc("t-link", true)).resolves.toMatchObject({ text: "doc" });
  await expect(files.readText("out/topics.txt", true)).rejects.toThrow();
  await expect(files.writeText("out/topics.txt", "x")).rejects.toThrow();
  symlinkSync(join(outside, "gone.txt"), join(root, "dangling.txt"));
  await expect(files.writeText("dangling.txt", "x")).rejects.toThrow("isn't a plain file");
  expect(readFileSync(join(outside, "topics.txt"), "utf8")).toBe("news");
  // Saving writes through the link, which stays a link.
  const loaded = await readVersioned(files, "topics.txt", true);
  await writeVersioned(files, "topics.txt", "more news", loaded.version);
  expect(readFileSync(join(outside, "topics.txt"), "utf8")).toBe("more news");
  expect(lstatSync(join(root, "topics.txt")).isSymbolicLink()).toBe(true);
  await files.writeDoc("t-link", "edited");
  expect(readFileSync(join(root, "t.md"), "utf8")).toBe("edited");
  expect(lstatSync(join(root, "t-link.md")).isSymbolicLink()).toBe(true);
});

test("a host that can't be reached fails as the host's error", async () => {
  await expect(remoteFiles(["/no/such/command"], "/tmp").docTree()).rejects.toThrow(HostError);
});

test("many folders on one host are read in one run: each its tree or docs, or why it couldn't be", async () => {
  const a = mkdtempSync(join(tmpdir(), "ms-many-"));
  const b = mkdtempSync(join(tmpdir(), "ms-many-"));
  const gone = join(a, "gone");
  mkdirSync(join(a, "notes"));
  writeFileSync(join(a, "notes", "plan.md"), "the plan\n");
  writeFileSync(join(a, "README.md"), "# A\n");
  writeFileSync(join(b, "Index.md"), "b's [[index]]\n");
  const [ta, tgone, tb] = await docTreesOn(["env"], [a, gone, b]);
  expect(ta).toEqual(await remoteFiles(["env"], a).docTree());
  expect(tb).toEqual(await remoteFiles(["env"], b).docTree());
  expect(tgone).toBeInstanceOf(FolderError);

  const texts = await readDocsOn(
    ["env"],
    [
      { root: a, names: ["notes/plan", "README", "missing"] },
      { root: b, names: [] },
      { root: gone, names: ["x"] },
      { root: b, names: ["Index"] },
    ],
  );
  expect(texts.slice(0, 2)).toEqual([["the plan\n", "# A\n", ""], []]);
  expect(texts[2]).toBeInstanceOf(FolderError);
  expect(texts[3]).toEqual(["b's [[index]]\n"]);
  await expect(docTreesOn(["/no/such/command"], [a])).rejects.toThrow(HostError);
  // A host that runs nothing (ssh can't reach it): a plain failure, for every folder on it.
  await expect(docTreesOn(["sh", "-c", "exit 255"], [a, b])).rejects.toThrow(/exited with 255/);
});
