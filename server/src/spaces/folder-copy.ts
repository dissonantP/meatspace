import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { cp, lstat, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { quote, sh } from "../agents/host-exec";
import { privateMatcher } from "../claude-accounts/paths";
import { lastLine } from "../machines/copy";
import { git } from "./git";

// Reads a folder of the machine this runs on, with its git repo, to copy it to another. Nothing in it is changed.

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

/** What's checked out and staged in the folder. */
const gitState = async (folder: string) =>
  existsSync(join(folder, ".git"))
    ? sh(
        [],
        `cd ${quote(folder)} && { git rev-parse HEAD; git symbolic-ref HEAD; git ls-files -s; } 2>&1 | git hash-object --stdin`,
      )
    : "";

export type Tar = {
  stream: Readable;
  /** Fails if tar did. */
  done: Promise<void>;
  stop: () => void;
};

/** A tar of what `contents` has of the folder `from`. `list` is a file to use for its paths. */
export async function tarOf(from: string, contents: Contents, list: string): Promise<Tar> {
  // Named one by one, so what goes is what was looked at, whatever the names have in them.
  const paths = [...contents.entries].flatMap(([path, { kind }]) => (kind === "other" ? [] : [`./${path}\0`]));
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
  const done = new Promise<void>((ok, fail) => {
    tar.once("error", fail);
    tar.once("close", (code) => (code === 0 ? ok() : fail(new Error(lastLine(said) ?? `tar ended with ${code}`))));
  });
  done.catch(() => undefined);
  // Read from the start: node drops what a program that has ended left unread, before the other machine answers.
  return { stream: tar.stdout.pipe(new PassThrough()), done, stop: () => void tar.kill() };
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
export async function ownGitFolder(folder: string, target: string) {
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

/** The folder's files and what's checked out and staged, to tell whether it's still what was copied. */
export async function stateOf(folder: string) {
  const shared = (await repoOf(folder)).kind === "shared";
  const { entries } = await contentsOf(folder, shared ? ".git" : undefined);
  const state: Record<string, string> = {};
  // Git writes its index anew when it's only asked for the status: what's staged is told below.
  for (const [path, { kind, size, changed }] of entries)
    if (path !== join(".git", "index")) state[path] = kind === "folder" ? kind : `${kind} ${size} ${changed}`;
  return { entries: state, git: await gitState(folder) };
}
export type State = Awaited<ReturnType<typeof stateOf>>;

/** Fails if the folder isn't as it was when `before` was taken. */
export function mustBeSame(folder: string, before: State, after: State) {
  const paths = new Set([...Object.keys(before.entries), ...Object.keys(after.entries)]);
  const changed = [...paths].filter((path) => before.entries[path] !== after.entries[path]);
  if (changed.length) throw new Error(`files in the folder changed during the move: ${changed.slice(0, 3).join(", ")}`);
  if (before.git !== after.git) throw new Error(`something was committed or staged in ${folder} during the move`);
}
