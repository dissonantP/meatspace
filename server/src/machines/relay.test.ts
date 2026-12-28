import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import { extract, type Header, pack } from "tar-stream";
import { expect, test } from "vitest";
import { relayTar } from "./relay";

type Entry = Partial<Header> & { name: string; content?: string };

/** What a machine that lies might send. */
function tar(entries: Entry[]) {
  const made = pack();
  const out = new PassThrough();
  made.pipe(out);
  for (const { content = "", ...header } of entries) made.entry(header, content);
  made.finalize();
  return out;
}

async function relay(entries: Entry[], options: Partial<Parameters<typeof relayTar>[1]> = {}) {
  const { output, done } = relayTar(tar(entries), {
    trusted: false,
    most: { bytes: 1000, entries: 10 },
    ...options,
  });
  const [sent, relayed] = await Promise.all([buffer(output), done]);
  const read = extract();
  const got: string[] = [];
  const source = new PassThrough();
  source.pipe(read);
  source.end(sent);
  for await (const entry of read) {
    got.push(`${entry.header.type} ${entry.header.name} ${(entry.header.mode ?? 0).toString(8)}`);
    entry.resume();
  }
  return { got, ...relayed };
}

test("what leaves the folder, or isn't a plain file, folder or link, fails", async () => {
  for (const name of ["../x", "a/../../x", "/etc/x"])
    await expect(relay([{ name, content: "x" }])).rejects.toThrow("leaves the folder");
  await expect(relay([{ name: "pipe", type: "fifo" }])).rejects.toThrow("isn't a file");
  await expect(relay([{ name: "a" }, { name: "./a" }])).rejects.toThrow("twice");
  await expect(relay([{ name: "x" }], { accept: (path) => path === "y" })).rejects.toThrow("wasn't asked for");
});

test("nothing is written through a link, links are last, and no file is setuid", async () => {
  const link: Entry = { name: "out", type: "symlink", linkname: "sub" };
  await expect(relay([link, { name: "OUT/x", content: "x" }])).rejects.toThrow("goes through a link");
  const { got } = await relay([link, { name: "sub/x", content: "x", mode: 0o4755 }]);
  expect(got).toEqual(["file sub/x 755", expect.stringContaining("symlink out")]);
});

test("more than the machine said it has fails", async () => {
  await expect(relay([{ name: "big", content: "x".repeat(2000) }])).rejects.toThrow("more than it said");
  const many = Array.from({ length: 11 }, (_, i) => ({ name: `f${i}` }));
  await expect(relay(many)).rejects.toThrow("more files than it said");
});

test("a .git file stays only if it leads to a git folder that comes along", async () => {
  const { left } = await relay([
    { name: "sub/.git", content: "gitdir: ../.git/modules/sub\n" },
    { name: "evil/.git", content: "gitdir: ../bare\n" },
    { name: "far/.git", content: "gitdir: /tmp/repo\n" },
    { name: ".git/commondir", content: "/tmp/repo\n" },
    { name: ".GIT/Hooks/pre-commit", content: "x" },
  ]);
  expect(left).toEqual(["evil/.git", "far/.git", ".git/commondir", ".GIT/Hooks/pre-commit"]);
});

test("a link doesn't lead out by way of names that differ only in case", async () => {
  const link = (name: string, linkname: string): Entry => ({ name, type: "symlink", linkname });
  expect((await relay([link("x", "/etc"), link("X", ".")])).left).toEqual(["x", "X"]);
  expect((await relay([link("y", "s/t"), link("l", "Y/../..")])).left).toEqual(["l"]);
});

test("a branch called like a file of git's goes along", async () => {
  const content = `${"a".repeat(40)}\n`;
  const branches = ["config", "gitdir", "fix/hooks", "hooks/x", "alternates"];
  const { left, got } = await relay(branches.map((name) => ({ name: `.git/refs/heads/${name}`, content })));
  expect(left).toEqual([]);
  expect(got).toHaveLength(5);
  // A reflog of one that isn't a config is left behind rather than failing the move.
  const log = { name: ".git/logs/refs/heads/config", content: `${content.trim()} ${content.trim()} a <a@b> 1 +0000\n` };
  expect((await relay([log])).left).toEqual([log.name]);
});

test("a hook or a pointer that only looks like a ref doesn't go along", async () => {
  const script = "ref: refs/x;touch${IFS}/tmp/pwned\n";
  const { left } = await relay([
    { name: ".git/hooks/pre-commit", content: script, mode: 0o755 },
    { name: ".git/commondir", content: "ref: refs/heads/main\n" },
    { name: ".git/refs/hooks/x", content: script },
  ]);
  expect(left).toEqual([".git/hooks/pre-commit", ".git/commondir", ".git/refs/hooks/x"]);
});

test("a folder that's a repo without a .git arrives as no repo", async () => {
  const head = { content: "ref: refs/heads/main\n" };
  const { left, got } = await relay(
    [
      { name: "HEAD", ...head },
      { name: "objects", type: "directory" },
      { name: "refs/heads/x", content: "x" },
      { name: "sub/head", ...head },
      { name: "sub/commondir", content: ".." },
      { name: "notes/HEAD", ...head },
    ],
    { most: { bytes: 1000, entries: 20 } },
  );
  expect(left).toEqual(["HEAD", "sub/head"]);
  expect(got).toContainEqual(expect.stringContaining("notes/HEAD"));
});
