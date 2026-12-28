import type { AgentCliId, AgentCliStatus, ClaudeAccountList, DocTree, FolderListing } from "@meatspace/shared";
import { detectClis } from "../agents/clis";
import { listFolders } from "../agents/folder-list";
import { type CommandPrefix, quote, runOnHost, sh } from "../agents/host-exec";
import { accountsHere, noAccounts } from "../claude-accounts/here";
import { slug } from "../slug";
import * as git from "../spaces/git";
import { docTreesOn, readDocsOn, remoteFiles } from "../spaces/remote-files";
import { localFiles, type SpaceFiles } from "../spaces/space-files";
import type { ReadLoad } from "../system/read";
import { type CommandRun, type CommandStart, runCommand } from "../tasks/command";
import { type SpawnOptions, TerminalRequestError } from "../terminals/backend";
import { loginProgram, remoteShell } from "../terminals/remote";

/** A worktree Meatspace made in `path`, on the new branch `branch` of `repo`. */
export type Worktree = { repo: string; path: string; branch: string };

/** Claude's saved logins on a host, and switching between them (../claude-accounts). */
export interface AccountsWork {
  list(): Promise<ClaudeAccountList>;
  switch(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** How the terminal in which one more is logged in is started. */
  add(): Promise<TerminalStart>;
}

/**
 * What Meatspace does on a host besides running agents: the folders, files, repos, agent CLIs and terminals there.
 * All of it fails with HostError if the host can't be reached.
 */
export interface HostWork {
  /** The files in the folder `root`. */
  files(root: string): SpaceFiles;
  /** The docs trees of many folders at once: each its tree, or why it couldn't be read. */
  docTrees(roots: string[]): Promise<(DocTree | Error)[]>;
  /** The texts of each folder's docs `names`, many folders at once, as SpaceFiles.readDocs gives them. */
  readDocs(folders: { root: string; names: string[] }[]): Promise<(string[] | Error)[]>;
  /** The subfolders of `path`, if it's at or under one of `roots`; the roots themselves without one. */
  listFolders(roots: readonly string[], path?: string): Promise<FolderListing>;
  /** Makes a new empty folder in `root`, named after `name`, and returns its path. */
  makeFolder(root: string, name: string): Promise<string>;
  /** Whether the folder has anything in it; `missing` if it isn't a real folder. */
  folderState(path: string): Promise<"files" | "empty" | "missing">;
  /** Removes a folder Meatspace made, with everything in it. */
  removeFolder(path: string): Promise<void>;
  /** Where the files attached to the space's messages are kept, unless the host is this machine. */
  attachmentsDir(spaceId: string): Promise<string>;
  /** Makes the folder a new git repo. */
  initRepo(path: string): Promise<void>;
  /** See git.ts mainBranch. */
  mainBranch(repo: string): Promise<string>;
  /** Whether a new branch can have that name. */
  branchNameFree(repo: string, branch: string): Promise<boolean>;
  /** Makes the empty folder `path` a worktree on a new branch cut from `from`. */
  addWorktree(worktree: Worktree, from: string): Promise<void>;
  /** Why the worktree can't be removed without losing work, if it can't (see git.ts). */
  unsafeWorktree(worktree: Worktree): Promise<string | undefined>;
  /** Takes the worktree out of its repo, with its files; its branch stays. */
  removeWorktree(worktree: Worktree): Promise<void>;
  /** Deletes the branch of a worktree that has been removed. */
  deleteBranch(worktree: Worktree): Promise<void>;
  /** Who serves the Sites of the spaces on it, with all that runs for them: this server, or the machine's own client. */
  sites?: "here" | "there";
  /** The agent CLIs there. */
  clis(): Promise<AgentCliStatus[]>;
  /** How a terminal with a shell in `cwd` is started; TerminalRequestError if there's no such folder. */
  shell(cwd: string): Promise<TerminalStart>;
  /** How a terminal running the agent CLI's own login is started. */
  login(cli: AgentCliId): TerminalStart;
  accounts: AccountsWork;
  /**
   * Runs a scheduled command there, in `cwd`; left out where only Meatspace's client can. Aborting `signal` stops it,
   * and a command on another machine also stops with the connection to it.
   */
  run?(start: CommandStart): Promise<CommandRun>;
  /** The machine's CPU, memory and programs; left out where only Meatspace's client can say. */
  load?: ReadLoad;
}

export type TerminalStart = Pick<SpawnOptions, "cwd" | "remote" | "machine">;

/** The host `prefix` runs commands on; this machine with none. */
export function commandWork(prefix: CommandPrefix): HostWork {
  const work: HostWork = {
    files: (root) => (prefix.length ? { ...remoteFiles(prefix, root), remote: { work, root } } : localFiles(root)),
    docTrees: (roots) => docTreesOn(prefix, roots),
    readDocs: (folders) => readDocsOn(prefix, folders),
    listFolders: (roots, path) => listFolders(prefix, roots, path),
    // mktemp makes it owner-only, with a name no other folder has.
    makeFolder: (root, name) => sh(prefix, `mktemp -d ${quote(root)}/${quote(slug(name, "space"))}-XXXXXX`),
    async folderState(path) {
      const p = quote(path);
      const script = `if [ -d ${p} ] && [ ! -L ${p} ]; then if [ -n "$(ls -A ${p})" ]; then echo files; else echo empty; fi; else echo missing; fi`;
      return (await sh(prefix, script)) as "files" | "empty" | "missing";
    },
    async removeFolder(path) {
      await sh(prefix, `rm -rf -- ${quote(path)}`);
    },
    attachmentsDir: async (spaceId) => `${await sh(prefix, 'printf %s "$HOME"')}/.meatspace/attachments/${spaceId}`,
    initRepo: (path) => git.initRepo(prefix, path),
    mainBranch: (repo) => git.mainBranch(prefix, repo),
    branchNameFree: (repo, branch) => git.branchNameFree(prefix, repo, branch),
    addWorktree: ({ repo, path, branch }, from) => git.addWorktree(prefix, repo, path, branch, from),
    unsafeWorktree: ({ repo, path, branch }) => git.unsafeWorktree(prefix, repo, path, branch),
    removeWorktree: ({ repo, path }) => git.removeWorktree(prefix, repo, path),
    deleteBranch: ({ repo, branch }) => git.deleteBranch(prefix, repo, branch),
    ...(!prefix.length && { sites: "here" as const, run: runCommand }),
    clis: () => detectClis(prefix),
    async shell(cwd) {
      if ((await runOnHost(prefix, `test -d ${quote(cwd)}`)).code !== 0)
        throw new TerminalRequestError(`there's no folder ${cwd}`);
      return { cwd, ...(prefix.length && { remote: { argv: remoteShell(prefix, cwd) } }) };
    },
    login: (cli) => loginProgram(prefix, cli),
    accounts: prefix.length ? noAccounts("Needs Meatspace's client") : accountsHere(),
  };
  return work;
}
