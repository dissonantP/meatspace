import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { runThere } from "../machines/copy";
import { contentsOf, repoOf } from "./folder-copy";
import { copyFolder, localSource } from "./move-copy";

vi.setConfig({ testTimeout: 30_000 });
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "folder-copy-")));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
/** A shell in a folder of its own, as `ssh box` would give one. */
const prefix = ["env", `HOME=${temp()}`];
/** Copies as a move does: `from` on this machine to `to` on the one `prefix` reaches. */
async function copy(from: string, to: string, onBytes?: () => void) {
  const source = localSource({
    claudeDir: temp(),
    attachments: temp(),
    ownFolders: [],
    resolveFolder: (path) => path,
    staging: join(temp(), "staging"),
  });
  const shared = (await repoOf(from)).kind === "shared";
  const { files, bytes, skipped } = await contentsOf(from);
  const look = { files, bytes, shared };
  return { skipped, ...(await copyFolder(source, from, prefix, to, { look, ...(onBytes && { onBytes }) })) };
}

function repo() {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "one\n");
  writeFileSync(join(dir, ".gitignore"), "node_modules\nvenv\n*.log\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "first");
  return dir;
}

test("a folder with odd names, links and scripts arrives as it is", async () => {
  const from = temp();
  const to = temp();
  mkdirSync(join(from, "empty"));
  mkdirSync(join(from, "-dash"));
  for (const name of ["-dash/ü [x]*", "line\nbreak", "back\\slash", "#x"]) writeFileSync(join(from, name), name);
  writeFileSync(join(from, "run.sh"), "#!/bin/sh\n");
  chmodSync(join(from, "run.sh"), 0o751);
  symlinkSync("nowhere", join(from, "link"));
  const sent = vi.fn();
  expect(await copy(from, to, sent)).toMatchObject({
    skipped: [],
  });
  expect(readFileSync(join(to, "-dash/ü [x]*"), "utf8")).toBe("-dash/ü [x]*");
  expect(existsSync(join(to, "line\nbreak"))).toBe(true);
  expect(existsSync(join(to, "back\\slash"))).toBe(true);
  expect(statSync(join(to, "run.sh")).mode & 0o777).toBe(0o751);
  expect(readlinkSync(join(to, "link"))).toBe("nowhere");
  expect(existsSync(join(to, "empty"))).toBe(true);
  expect(sent).toHaveBeenCalled();
});

test("what can be installed again is left out only where git ignores it", async () => {
  const from = repo();
  const to = temp();
  mkdirSync(join(from, "node_modules/x"), { recursive: true });
  mkdirSync(join(from, "venv"));
  writeFileSync(join(from, "venv/pyvenv.cfg"), "");
  mkdirSync(join(from, "kept/node_modules"), { recursive: true });
  writeFileSync(join(from, "kept/.gitignore"), "!node_modules\n");
  writeFileSync(join(from, "kept/node_modules/x"), "x");
  writeFileSync(join(from, "own.log"), "ignored, but not made again");
  expect((await copy(from, to)).skipped.sort()).toEqual(["node_modules", "venv"]);
  expect(existsSync(join(to, "node_modules"))).toBe(false);
  expect(existsSync(join(to, "kept/node_modules/x"))).toBe(true);
  expect(existsSync(join(to, "own.log"))).toBe(true);
  expect(git(to, "status", "--porcelain")).toBe("?? kept/");
});

test("a worktree becomes a repo of its own, with everything git had of it", async () => {
  const main = repo();
  git(main, "branch", "other");
  writeFileSync(join(main, "a.txt"), "stashed\n");
  git(main, "stash");
  const from = join(temp(), "tree");
  git(main, "worktree", "add", "-q", "-b", "work", from);
  writeFileSync(join(from, "a.txt"), "two\n");
  git(from, "commit", "-qam", "unpushed");
  writeFileSync(join(from, "staged.txt"), "staged\n");
  git(from, "add", "staged.txt");
  writeFileSync(join(from, "a.txt"), "unstaged\n");
  writeFileSync(join(from, "untracked.txt"), "untracked\n");
  const status = git(from, "status", "--porcelain");
  expect(await repoOf(from)).toEqual({
    kind: "shared",
    bytes: expect.any(Number),
    warning: expect.stringContaining("its own copy"),
  });
  const to = temp();
  const { mustBeAsCopied } = await copy(from, to);
  expect(statSync(join(to, ".git")).isDirectory()).toBe(true);
  expect(git(to, "status", "--porcelain")).toBe(status);
  expect(git(to, "branch", "--show-current")).toBe("work");
  expect(git(to, "log", "--format=%s")).toBe("unpushed\nfirst");
  expect(git(to, "show", ":staged.txt")).toBe("staged");
  expect(git(to, "stash", "list")).toContain("stash@{0}");
  expect(git(to, "branch", "--format=%(refname:short)").split("\n").sort()).toEqual(["main", "other", "work"]);
  git(to, "fsck", "--strict");
  git(to, "commit", "-qm", "goes on");
  // Here nothing changed.
  expect(git(from, "status", "--porcelain")).toBe(status);
  expect(git(from, "log", "-1", "--format=%s")).toBe("unpushed");
  // Asking for the status isn't a change, nor is what's done in the others; a commit is one.
  git(from, "update-index", "--force-write-index");
  git(main, "commit", "-q", "--allow-empty", "-m", "elsewhere");
  await mustBeAsCopied();
  git(from, "commit", "-qm", "meanwhile");
  await expect(mustBeAsCopied()).rejects.toThrow("committed or staged");
  // The repo it was cut from is shared as well now, so it's sent the same way.
  expect(await repoOf(main)).toEqual({
    kind: "shared",
    bytes: expect.any(Number),
    warning: expect.stringContaining("its own copy"),
  });
  const mainThere = temp();
  await copy(main, mainThere);
  expect(git(mainThere, "branch", "--show-current")).toBe("main");
  expect(git(mainThere, "worktree", "list").split("\n")).toHaveLength(1);
});

test("a repo that can't be taken out of where it is, is said beforehand", async () => {
  const main = repo();
  expect(await repoOf(main)).toEqual({ kind: "whole" });
  const from = join(temp(), "tree");
  git(main, "worktree", "add", "-q", "-b", "work", from);
  writeFileSync(join(git(from, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD"), "x");
  expect((await repoOf(from)).blocker).toMatch("merge");
  mkdirSync(join(main, "part"));
  expect((await repoOf(join(main, "part"))).warning).toMatch(main);
  const borrows = join(temp(), "borrows");
  git(main, "clone", "-q", "--shared", main, borrows);
  expect((await repoOf(borrows)).blocker).toMatch("borrows");
  const elsewhere = temp();
  git(elsewhere, "init", "-q", `--separate-git-dir=${join(temp(), "git")}`);
  expect((await repoOf(elsewhere)).blocker).toMatch("another folder");
  // One that only says it's a worktree of a repo, to have that sent.
  const fake = temp();
  mkdirSync(join(fake, "wt"));
  writeFileSync(join(fake, ".git"), `gitdir: ${join(fake, "wt")}\n`);
  writeFileSync(join(fake, "wt", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(fake, "wt", "commondir"), join(main, ".git"));
  writeFileSync(join(fake, "wt", "gitdir"), join(fake, ".git"));
  expect((await repoOf(fake)).blocker).toMatch("doesn't have the folder");
  writeFileSync(join(fake, ".git"), `gitdir: ${git(from, "rev-parse", "--absolute-git-dir")}\n`);
  expect((await repoOf(fake)).blocker).toMatch("doesn't have the folder");
  expect((await contentsOf(main)).gitFiles).toEqual([]);
  // A submodule's repo is in that of the folder; a worktree's is found by its full path.
  mkdirSync(join(main, "sub"));
  writeFileSync(join(main, "sub/.git"), "gitdir: ../.git/modules/sub\n");
  git(main, "worktree", "add", "-q", "-b", "inner", join(main, "inner"));
  expect((await contentsOf(main)).gitFiles).toEqual(["inner/.git"]);
});

test("a copy that isn't whole fails", async () => {
  const from = temp();
  writeFileSync(join(from, "a"), "a");
  const to = temp();
  writeFileSync(join(to, "extra"), "was there");
  await expect(copy(from, to)).rejects.toThrow("not all files arrived");
  const late = copy(from, temp(), () => writeFileSync(join(from, "new"), "meanwhile")).then((c) => c.mustBeAsCopied());
  await expect(late).rejects.toThrow("changed during the move: new");
  await expect(copy(from, "/proc/nowhere")).rejects.toThrow(/nowhere/);
});

test("a shell on the other machine: its greeting is passed over, its errors are told", async () => {
  expect(await runThere(["sh", "-c", "echo Welcome; exec sh", "x"], "cat; echo done", {})).toBe("done");
  await expect(runThere(prefix, "echo no space >&2; exit 3")).rejects.toThrow("no space");
  await expect(runThere(["sh", "-c", "echo refused >&2; exit 255"], "true")).rejects.toThrow("refused");
  const limited = `echo 'meatspace-client {"protocol":3}'; exec cat >/dev/null`;
  await expect(runThere(["sh", "-c", limited], "true")).rejects.toThrow("only opens the Meatspace client");
  const stop = new AbortController();
  setTimeout(() => stop.abort(new Error("stopped")), 200);
  await expect(runThere(prefix, "exec sleep 20", { signal: stop.signal })).rejects.toThrow("stopped");
  await expect(runThere(prefix, "exec sleep 20", { quietMs: 200 })).rejects.toThrow("stopped answering");
  expect(await runThere(prefix, "for i in 1 2 3 4 5; do sleep 0.2; echo $i; done", { quietMs: 700 })).toMatch(/5$/);
});

test("a machine can't make with its two tars what it couldn't with one", async () => {
  const from = repo();
  const honest = localSource({
    claudeDir: temp(),
    attachments: temp(),
    ownFolders: [],
    resolveFolder: (path) => path,
    staging: join(temp(), "staging"),
  });
  // It says the folder shares its repo, and sends files where the repo's should be.
  const lying = { ...honest, tar: () => honest.tar({ kind: "files", folder: from }) };
  const look = { files: 10, bytes: 1000, shared: true };
  await expect(copyFolder(lying, from, prefix, temp(), { look })).rejects.toThrow("wasn't asked for");
});
