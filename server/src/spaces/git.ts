import { type CommandPrefix, quote, sh } from "../agents/host-exec";
import { FolderError } from "../agents/registry";

/** Runs git in `cwd` on the host `prefix` reaches, never prompting, and returns its trimmed output. */
export const git = (prefix: CommandPrefix, cwd: string, ...args: string[]) =>
  sh(prefix, `cd ${quote(cwd)} && GIT_TERMINAL_PROMPT=0 exec git ${args.map(quote).join(" ")}`);

/** Makes `folder` a new git repo. */
export async function initRepo(prefix: CommandPrefix, folder: string) {
  await git(prefix, folder, "init", "--quiet");
}

/**
 * The main branch of the repo whose top folder is `repo`: the one origin's HEAD names, else `main`, else `master`.
 * Refused if `repo` isn't a repo's top folder or it has none of those branches.
 */
export async function mainBranch(prefix: CommandPrefix, repo: string): Promise<string> {
  const top = await git(prefix, repo, "rev-parse", "--show-toplevel").catch(() => undefined);
  if (!top || top !== (await sh(prefix, `cd ${quote(repo)} && pwd -P`)))
    throw new FolderError(`${repo} isn't a git repo's top folder`);
  const origin = await git(prefix, repo, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD").catch(
    () => "",
  );
  for (const branch of [origin.replace(/^origin\//, ""), "main", "master"])
    if (branch && (await git(prefix, repo, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`).then(yes, no)))
      return branch;
  throw new FolderError(`${repo} has no main branch`);
}

const yes = () => true;
const no = () => false;

/** Whether a new branch can be called `branch` (a name without slashes): no branch has it, or has it as a folder. */
export const branchNameFree = async (prefix: CommandPrefix, repo: string, branch: string) =>
  (await git(prefix, repo, "for-each-ref", "--count=1", "--format=%(refname)", `refs/heads/${branch}`)) === "";

/**
 * Adds a worktree of `repo` in the empty folder `folder`, on the new branch `branch` cut from `from`.
 * If git fails partway (e.g. the repo's post-checkout hook fails), the worktree and branch are taken out again.
 */
export async function addWorktree(prefix: CommandPrefix, repo: string, folder: string, branch: string, from: string) {
  try {
    await git(prefix, repo, "worktree", "add", "--quiet", "-b", branch, "--", folder, from);
  } catch (e) {
    await git(prefix, repo, "worktree", "remove", "--force", "--", folder).catch(no);
    await git(prefix, repo, "branch", "-D", "--", branch).catch(no);
    throw e;
  }
}

/** Takes the worktree in `folder` out of `repo`, with its files, even if they have changes; its branch stays. */
export async function removeWorktree(prefix: CommandPrefix, repo: string, folder: string) {
  await git(prefix, repo, "worktree", "remove", "--force", "--", folder);
}

/**
 * Why the worktree in `folder` (on branch `branch` of `repo`) can't be removed without losing work, or undefined if it
 * can: it has no uncommitted changes to tracked files, and its commits are on a remote, in the main branch, or
 * squash-merged (the main branch already has its changes, or its merged PR's head is its tip). Untracked and ignored
 * files (node_modules) don't count.
 */
export async function unsafeWorktree(
  prefix: CommandPrefix,
  repo: string,
  folder: string,
  branch: string,
): Promise<string | undefined> {
  if ((await git(prefix, folder, "status", "--porcelain", "--untracked-files=no")) !== "")
    return "it has uncommitted changes";
  const head = await git(prefix, folder, "rev-parse", "HEAD");
  if ((await git(prefix, folder, "branch", "-r", "--contains", head)) !== "") return undefined;
  const main = await mainBranch(prefix, repo).catch(() => undefined);
  for (const ref of main ? [main, `origin/${main}`] : []) {
    if (await git(prefix, repo, "merge-base", "--is-ancestor", head, ref).then(yes, no)) return undefined;
    // Squash-merged: merging the branch into main changes nothing.
    const merged = await git(prefix, repo, "merge-tree", "--write-tree", ref, head).catch(() => "");
    if (merged && merged === (await git(prefix, repo, "rev-parse", `${ref}^{tree}`).catch(() => undefined)))
      return undefined;
  }
  const prHeads = await sh(
    prefix,
    `cd ${quote(repo)} && exec gh pr list --head ${quote(branch)} --state merged --json headRefOid --jq '.[].headRefOid'`,
  ).catch(() => "");
  if (prHeads.split("\n").includes(head)) return undefined;
  return "its commits aren't on a remote or merged";
}

/** Deletes the local branch `branch` of `repo`. */
export async function deleteBranch(prefix: CommandPrefix, repo: string, branch: string) {
  await git(prefix, repo, "branch", "-D", "--", branch);
}
