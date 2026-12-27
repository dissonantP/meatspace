import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { type CommandPrefix, quote, sh } from "../agents/host-exec";
import { privateMatcher } from "../claude-accounts/paths";
import { lastLine, runThere } from "../machines/copy";
import { git } from "./git";

// Copies a folder of this machine to another one, with its git repo. Nothing here is changed.

/** What's in a folder: every file, link and folder, by its path from there, as they are now. */
type Contents = {
  entries: Map<string, { kind: "file" | "link" | "folder" | "other"; size: number; changed: number }>;
  files: number;
  bytes: number;
  /** The folders left out, as they can be installed again there (and may not run on another kind of machine). */
  skipped: string[];
  /** The `.git` files below it that lead to a repo by its full path or outside it: worktrees, mostly. */
  gitFiles: string[];
};

/** Looks through `folder`, but for the path `without`. */
export async function contentsOf(folder: string, without?: string): Promise<Contents> {
  const found: Contents = { entries: new Map(), files: 0, bytes: 0, skipped: [], gitFiles: [] };
  // A login doesn't go to another machine with the folder it's under.
  const isPrivate = privateMatcher();
  const root = realpathSync(folder);
  const look = async (dir: string) => {
    const names = await readdir(join(folder, dir));
    if (dir && (basename(dir) === "node_modules" || names.includes("pyvenv.cfg")) && (await isIgnored(folder, dir))) {
      found.entries.delete(dir);
      found.skipped.push(dir);
      return;
    }
    for (const name of names) {
      const path = join(dir, name);
      if (path === without || isPrivate(join(root, path))) continue;
      const at = await lstat(join(folder, path));
      const kind = at.isFile() ? "file" : at.isSymbolicLink() ? "link" : at.isDirectory() ? "folder" : "other";
      found.entries.set(path, { kind, size: at.size, changed: at.mtimeMs });
      if (kind === "file" || kind === "link") found.files++;
      if (kind === "file") {
        found.bytes += at.size;
        if (name === ".git" && dir && !leadsInside(folder, path)) found.gitFiles.push(path);
      }
      if (kind === "folder") await look(path);
    }
  };
  await look("");
  return found;
}

/** Whether the `.git` file leads to a git folder that comes along with it, as a submodule's does. */
function leadsInside(folder: string, path: string) {
  const to = /^gitdir: (.+)$/m.exec(readFileSync(join(folder, path), "utf8"))?.[1];
  return !!to && !isAbsolute(to) && resolve(folder, dirname(path), to).startsWith(`${folder}/`);
}

const isIgnored = (folder: string, path: string) =>
  git([], dirname(join(folder, path)), "check-ignore", "-q", "--", basename(path)).then(
    () => true,
    () => false,
  );

/** The first few paths that aren't the same in both. */
function changedBetween(before: Contents, after: Contents): string[] {
  const paths = new Set([...before.entries.keys(), ...after.entries.keys()]);
  return [...paths].filter((path) => {
    // Git writes it anew when it's only asked for the status: `gitState` tells whether it says something else.
    if (path === join(".git", "index")) return false;
    const a = before.entries.get(path);
    const b = after.entries.get(path);
    return a?.kind !== b?.kind || (a?.kind !== "folder" && (a?.size !== b?.size || a?.changed !== b?.changed));
  });
}

/** What's checked out and staged in the folder. */
const gitState = async (folder: string) =>
  existsSync(join(folder, ".git"))
    ? sh(
        [],
        `cd ${quote(folder)} && { git rev-parse HEAD; git symbolic-ref HEAD; git ls-files -s; } 2>&1 | git hash-object --stdin`,
      )
    : "";

export type Sending = { onBytes?: (bytes: number) => void; signal?: AbortSignal };

/** Copies what's in `from` here to the folder `to` there, which is made if need be. `list` is a file to use for its paths. */
export async function sendFolder(
  prefix: CommandPrefix,
  from: string,
  to: string,
  { contents, list, ...sending }: Sending & { contents?: Contents; list: string },
) {
  const { entries } = contents ?? (await contentsOf(from));
  // Named one by one, so what goes is what was looked at, whatever the names have in them.
  const paths = [...entries].flatMap(([path, { kind }]) => (kind === "other" ? [] : [`./${path}\0`]));
  await writeFile(list, paths.join(""), { mode: 0o600 });
  const tar = spawn("nice", ["-n", "19", "tar", "--null", "--no-recursion", "-T", list, "-cf", "-"], {
    cwd: from,
    stdio: ["ignore", "pipe", "pipe"],
    // Else a Mac's tar adds files of its own.
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  let said = "";
  tar.stderr.on("data", (chunk: Buffer) => {
    said = (said + chunk).slice(-4000);
  });
  const packed = new Promise<void>((done, fail) => {
    tar.once("error", fail);
    tar.once("close", (code) => (code === 0 ? done() : fail(new Error(lastLine(said) ?? `tar ended with ${code}`))));
  });
  packed.catch(() => undefined);
  // Read from the start: node drops what a program that has ended left unread, before the other machine answers.
  const input = tar.stdout.pipe(new PassThrough());
  try {
    const script = `umask 077; mkdir -p -- ${quote(to)} && cd -- ${quote(to)} && tar -xpof -`;
    await runThere(prefix, script, { ...sending, input });
  } catch (e) {
    // What went wrong here is what the other side then stumbled over.
    if (tar.exitCode) await packed;
    throw e;
  } finally {
    tar.kill();
  }
  await packed;
}

/** What git says of the folder: how its repo can be copied, what's in the way of that, and what to tell the user. */
export type Repo = {
  /** `whole`: it's all in the folder. `shared`: other folders work in it too, so this one gets a repo of its own there. */
  kind: "none" | "whole" | "shared";
  /** How big the part of it is that isn't in the folder. */
  bytes?: number;
  blocker?: string;
  warning?: string;
};

export async function repoOf(folder: string): Promise<Repo> {
  const dotGit = join(folder, ".git");
  const at = lstatSync(dotGit, { throwIfNoEntry: false });
  if (!at) {
    const top = await git([], folder, "rev-parse", "--show-toplevel").catch(() => "");
    return top
      ? { kind: "none", warning: `The folder is a part of the git repo ${top}, which doesn't come along.` }
      : { kind: "none" };
  }
  const dirs = await gitDirs(folder).catch(() => undefined);
  if (!dirs) return at.isDirectory() ? { kind: "whole" } : { kind: "none", blocker: "Its git repo can't be read." };
  const { own, common } = dirs;
  const isWorktree = own !== common;
  if (!isWorktree && !at.isDirectory())
    return { kind: "none", blocker: `Its git repo is in another folder, ${common}.` };
  if (existsSync(join(common, "objects", "info", "alternates")))
    return { kind: "whole", blocker: "Its git repo borrows from another repo on this machine." };
  if (isWorktree && !isWorktreeOf(folder, own, common))
    return { kind: "none", blocker: `Its git repo, ${common}, doesn't have the folder as one of its worktrees.` };
  const worktrees = join(common, "worktrees");
  if (!isWorktree && !(existsSync(worktrees) && (await readdir(worktrees)).length)) return { kind: "whole" };
  const blocker = blockerOf(own, common);
  const { bytes } = await contentsOf(join(common, "objects"));
  return {
    kind: "shared",
    bytes,
    ...(blocker && { blocker }),
    warning: "Its git repo has other worktrees. It gets its own copy there: new commits won't show up in the others.",
  };
}

/** The git folder of the folder itself, and that of its repo, which is the same but in a worktree. */
export async function gitDirs(folder: string) {
  const [own = "", common = ""] = (await git([], folder, "rev-parse", "--git-dir", "--git-common-dir")).split("\n");
  return { own: resolve(folder, own), common: resolve(folder, common) };
}

/** Whether the repo has the folder as a worktree: what's in the folder can name any repo here, to have that one sent. */
function isWorktreeOf(folder: string, own: string, common: string): boolean {
  try {
    const named = resolve(own, readFileSync(join(own, "gitdir"), "utf8").trim());
    return (
      realpathSync(dirname(own)) === realpathSync(join(common, "worktrees")) &&
      realpathSync(named) === realpathSync(join(folder, ".git"))
    );
  } catch {
    return false;
  }
}

/** What can't be taken out of a repo that's shared. */
function blockerOf(own: string, common: string): string | undefined {
  const busy = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "rebase-merge", "rebase-apply"];
  if (busy.some((name) => existsSync(join(own, name)))) return "A merge or rebase isn't finished in its folder.";
  if (existsSync(join(own, "modules"))) return "Its git repo has submodules.";
  if (existsSync(join(common, "shallow"))) return "Its git repo is a shallow clone.";
  if (/^\s*refstorage\s*=\s*(?!files\b)/im.test(readFileSync(join(common, "config"), "utf8")))
    return "Its git repo keeps its branches in a format that can't be copied.";
  return undefined;
}

/**
 * Makes `target` a git folder for `folder` alone, whose repo is shared: every branch, commit and stash, with what's
 * checked out and staged in this folder. Its objects are linked, not copied, where that's possible.
 */
async function ownGitFolder(folder: string, target: string) {
  const { own, common } = await gitDirs(folder);
  // As a mirror, so all of its refs come as they are. By its path, so objects no branch has yet (staged ones) come too.
  await git([], dirname(target), "clone", "--quiet", "--mirror", "--", folder, target);
  const copy = async (from: string, name: string) => {
    if (existsSync(join(from, name))) await cp(join(from, name), join(target, name), { recursive: true, force: true });
  };
  for (const name of ["config", "hooks", "info", "lfs", "logs/refs/stash"]) await copy(common, name);
  const shared = (await readdir(own)).filter((name) => name.startsWith("sharedindex."));
  for (const name of ["HEAD", "index", "config.worktree", "info", ...shared]) await copy(own, name);
  const config = join(target, "config");
  await git([], target, "config", "--file", config, "core.bare", "false");
  await git([], target, "config", "--file", config, "--unset-all", "core.worktree").catch(() => undefined);
}

/**
 * Copies the space folder `from` to the new, empty folder `to` there, with its git repo, and checks that all of it is
 * there. `staging` is a folder for what's made on the way. Returns the folders left out, and a check that fails once
 * the folder here isn't as it was copied any more.
 */
export async function copyFolder(
  prefix: CommandPrefix,
  from: string,
  to: string,
  { staging, ...sending }: Sending & { staging: string },
): Promise<{ skipped: string[]; mustBeAsCopied: () => Promise<void> }> {
  await mkdir(staging, { recursive: true, mode: 0o700 });
  const own = await mkdtemp(join(staging, "folder-"));
  const list = join(own, "paths");
  const shared = (await repoOf(from)).kind === "shared";
  const without = shared ? ".git" : undefined;
  const state = await gitState(from);
  const before = await contentsOf(from, without);
  let { files, bytes } = before;
  if (shared) {
    const repo = join(own, "repo");
    await mkdir(repo);
    await ownGitFolder(from, join(repo, ".git"));
    const contents = await contentsOf(repo);
    files += contents.files;
    bytes += contents.bytes;
    await sendFolder(prefix, repo, to, { contents, list, ...sending });
  }
  await sendFolder(prefix, from, to, { contents: before, list, ...sending });
  const mustBeAsCopied = async () => {
    const changed = changedBetween(before, await contentsOf(from, without));
    if (changed.length)
      throw new Error(`files in the folder changed during the move: ${changed.slice(0, 3).join(", ")}`);
    if ((await gitState(from)) !== state)
      throw new Error(`something was committed or staged in ${from} during the move`);
  };
  await mustBeAsCopied();
  const there = await runThere(prefix, `cd -- ${quote(to)} && ${COUNT}`, sending.signal && { signal: sending.signal });
  if (there.replace(/\s+/g, " ") !== `${files} ${bytes}`)
    throw new Error(
      `not all files arrived: ${files} files of ${bytes} bytes went, ${there.replace(/\s+/g, " files of ")} bytes are there`,
    );
  return { skipped: before.skipped, mustBeAsCopied };
}

/** Prints how many files and links are in the folder, and how many bytes the files have, on Linux and a Mac. */
const COUNT = [
  "find . \\( -type f -o -type l \\) -print0 | tr -dc '\\0' | wc -c | tr -d ' '",
  "find . -type f -exec ls -lnq {} + | awk '{ s += $5 } END { printf \"%.0f\\n\", s }'",
].join("; ");
