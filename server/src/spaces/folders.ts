import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type CreateSpaceRequest,
  HOME_SPACE_ID,
  type Space,
  type SpaceFolder,
  type SpaceSettings,
  type UpdateSpaceRequest,
} from "@meatspace/shared";
import { hostOf, isMeatspaceHost, isRemote } from "../agents/off-machine";
import { FolderError } from "../agents/registry";
import { commandWork, type HostWork, type Worktree } from "../hosts/work";
import { slug } from "../slug";
import { localFiles, type SpaceFiles } from "./space-files";
import { BadSpaceChangeError, type SpaceChange, type SpaceStore } from "./store";

/** A folder Meatspace made for a space (Auto, New git repo, New worktree) on `host`, now that it has been made. */
type MadeFolder = Exclude<SpaceFolder, { kind: "existing" }> & { path: string; host: string };

/** Where files attached to messages are kept on this machine, in Meatspace's data folder. */
export const attachmentsRoot = (dataDir: string) => join(dataDir, "attachments");

export type SpaceFoldersOptions = {
  /** Where files attached to messages are kept on this machine, one folder per space (not in the spaces' own folders, which are often repos). */
  attachments: string;
  /** Where Auto folders are made now, flat: one folder per space. */
  root: () => string;
  /** `path` as a working folder on `host`, if it's allowed there (else FolderError); see agents/hosts.ts. */
  resolveFolder: (path: string, host?: string) => string;
  /** Fails unless `host` is one of the configured hosts. */
  checkHost: (host: string) => void;
  /**
   * What Meatspace can do on another host and the folder new git repos and worktrees there are made in (its first
   * allowed folder); FolderError if it can't do anything there.
   */
  remote: (host: string) => { work: HostWork; root: string };
  /** Wakes a host that was let go (see AgentManager.wakeHost), before something is done there. */
  wake?: (host: string) => Promise<void> | undefined;
  /** Whether it was let go. */
  asleep?: (host: string) => boolean;
};

/** Where a New git repo or New worktree is made: its host, and how to make its folder. */
type Maker = { work: HostWork; root: () => string; makeFolder: (name: string) => Promise<string> };

const HERE = commandWork([]);

/**
 * Spaces' working folders. An Auto space gets a flat folder under the spaces root, named after the
 * space plus a short id, the first time one is needed; it never moves, so renaming or moving the
 * space, or changing the spaces root, doesn't change it. An Existing folder is any folder allowed
 * on the space's host. A New git repo or New worktree is a flat folder too, made with the space; on another host
 * it's made in the host's first allowed folder.
 * Whichever it is, the space's docs are the markdown files in it.
 */
export class SpaceFolders {
  constructor(
    private readonly spaces: SpaceStore,
    private readonly opts: SpaceFoldersOptions,
  ) {}

  /**
   * Creates the space with its host checked and its chosen folder: an Existing folder checked on the space's host, as
   * its real path; Auto left unset; a New git repo or New worktree made first, so the space only
   * exists once its folder does.
   */
  async create(req: CreateSpaceRequest & { createdBy?: string }): Promise<Space> {
    const { folder, ...settings } = req.settings ?? {};
    if (settings.host !== undefined) this.opts.checkHost(settings.host);
    if (folder?.kind === "existing") {
      const path = this.opts.resolveFolder(folder.path, hostOf(settings));
      return this.spaces.create({ ...req, settings: { ...settings, folder: { kind: "existing", path } } });
    }
    if (folder?.kind === "auto")
      return this.allocated(this.spaces.create({ ...req, settings: { ...settings, folder } }));
    if (folder?.kind !== "new-repo" && folder?.kind !== "new-worktree") return this.spaces.create({ ...req, settings });
    // Everything that can be refused is checked before anything is made.
    await this.opts.wake?.(hostOf(settings));
    const { work, makeFolder } = this.maker(hostOf(settings));
    this.spaces.checkName(req.parentId ?? HOME_SPACE_ID, req.name.trim());
    const repo = folder.kind === "new-worktree" ? this.opts.resolveFolder(folder.repo, hostOf(settings)) : undefined;
    const base = repo && { repo, from: await work.mainBranch(repo) };
    const path = await makeFolder(req.name);
    const made = await (base ? worktree(work, base.repo, base.from, req.name, path) : newRepo(work, path)).catch(
      async (e) => {
        await work.removeFolder(path).catch((err) => console.error("removing a folder:", err));
        throw e;
      },
    );
    return this.spaces.create({ ...req, settings: { ...settings, folder: made } });
  }

  /**
   * The space, with its folder made now if it's Auto and has none yet, so choosing Auto gives it a folder at once
   * rather than when its agent first starts. On another host it stays unset until its agent first starts (see `agentFolder`).
   */
  allocated(space: Space): Space {
    const { folder } = space.settings;
    if (folder?.kind !== "auto" || folder.path || isRemote(space.settings)) return space;
    this.make(space);
    return this.spaces.get(space.id);
  }

  /** How a New git repo or New worktree is made on `host`: in a flat folder here, or in the host's first root there. */
  maker(host: string): Maker {
    if (isMeatspaceHost(host))
      return { work: HERE, root: () => this.opts.root(), makeFolder: async (name) => this.makeFlatFolder(name) };
    const { work, root } = this.opts.remote(host);
    return { work, root: () => root, makeFolder: (name) => work.makeFolder(root, name) };
  }

  /**
   * The change to store, checked: a new name must be free among its siblings, a new host one of the hosts, and a picked folder allowed
   * on the space's host, as its real path. A space with a folder or a chat only changes host when the request says where
   * its folder is, so a page from before that was asked never leaves them behind. Auto on another host is the folder the
   * space had there, if it had one. Nothing is changed yet.
   */
  checked(id: string, { name, settings = {} }: UpdateSpaceRequest, { chat = false } = {}): SpaceChange {
    const { folder, ...rest } = settings;
    const { parentId, settings: old } = this.spaces.get(id);
    if (name && parentId !== null) this.spaces.checkName(parentId, name, id);
    const host = rest.host ?? hostOf(old);
    if (rest.host !== undefined) this.opts.checkHost(rest.host);
    if (rest.siteFolder && !old.siteFolder) throw new BadSpaceChangeError("the space has no site yet: create it first");
    const moved = host !== hostOf(old);
    if (moved && !folder && (old.folder?.path || chat))
      throw new BadSpaceChangeError(
        'this would leave its files behind: reload the page, which is out of date (in the API, also send folder {"kind": "auto"})',
      );
    // Choosing Auto again keeps the folder it has: it never moves.
    const keeps = folder?.kind === "auto" && !moved && old.folder?.kind === "auto" && old.folder.path;
    const onThatHost = moved && folder?.kind !== "existing";
    const picked = keeps ? undefined : onThatHost ? this.folderHadOn(old, host) : folder;
    const resolved =
      picked?.kind === "existing" ? { ...picked, path: this.opts.resolveFolder(picked.path, host) } : picked;
    return {
      ...(name && { name }),
      settings: { ...rest, ...(resolved && { folder: resolved }), ...(moved && { folders: foldersLeft(old) }) },
    };
  }

  /** The folder the space had on `host`, if it's still there and allowed; else Auto. */
  private folderHadOn({ folders }: SpaceSettings, host: string): SpaceFolder {
    const had = folders?.[host];
    if (!had?.path || (isMeatspaceHost(host) && !existsSync(had.path))) return { kind: "auto" };
    try {
      if (had.kind === "existing") this.opts.resolveFolder(had.path, host);
    } catch {
      return { kind: "auto" };
    }
    return had;
  }

  /** The space's folder, made first if it's Auto and doesn't have one yet (e.g. when its agent starts). */
  ensure(id: string): string {
    const space = this.spaces.get(id);
    this.localOnly(hostOf(space.settings));
    this.free(id);
    return this.existing(space) ?? this.make(space);
  }

  /**
   * Where the space's agent works: an Existing folder, or one Meatspace made on another host (the agent's host checks
   * it as the agent starts), else the folder Meatspace made for it here. An Auto space with no folder yet gets one
   * made first, on its own host (on another host, in the host's first allowed folder).
   */
  async agentFolder(id: string): Promise<string> {
    const space = this.spaces.get(id);
    const { folder } = space.settings;
    const host = hostOf(space.settings);
    this.free(id);
    if (folder?.path && (folder.kind === "existing" || !isMeatspaceHost(host))) return folder.path;
    if (isMeatspaceHost(host)) return this.ensure(id);
    await this.opts.wake?.(host);
    const path = await this.maker(host).makeFolder(space.name);
    this.spaces.setFolder(id, { kind: "auto", path });
    return path;
  }

  /** Refuses (FolderError) one that's being handed over: nothing is made, run or written there. */
  private free(id: string) {
    const why = this.spaces.held(id);
    if (why) throw new FolderError(why);
  }

  onAnotherHost(id: string): boolean {
    return isRemote(this.spaces.get(id).settings);
  }

  /** The space's docs by name, in name order; an Auto space with no folder yet has none. */
  async docs(id: string): Promise<string[]> {
    await this.wake(id);
    return (await this.files(id)?.docTree())?.docs ?? [];
  }

  /**
   * The files in the space's folder, on whichever host it is, if it has a folder yet (see `existing`);
   * undefined for an Auto space that has none.
   */
  files(id: string): SpaceFiles | undefined {
    const space = this.spaces.get(id);
    const host = hostOf(space.settings);
    const path = this.existing(space);
    if (path === undefined) return undefined;
    return this.workOn(host).files(path);
  }

  /** Has the space's machine up, if it was let go so that it can sleep: for what the user or an agent does there. */
  async wake(id: string): Promise<void> {
    await this.opts.wake?.(hostOf(this.spaces.get(id).settings));
  }

  /** Whether the space's machine was let go: what's only a look at it can wait. */
  asleep(id: string): boolean {
    return this.opts.asleep?.(hostOf(this.spaces.get(id).settings)) === true;
  }

  /** Who serves the space's site (see HostWork.sites); undefined if nobody on its host can. */
  servesSite(id: string): HostWork["sites"] {
    return this.workOn(hostOf(this.spaces.get(id).settings)).sites;
  }

  /** The path of the space's folder on its host, if it has one yet. */
  pathOf(id: string): string | undefined {
    return this.existing(this.spaces.get(id));
  }

  /**
   * Where the files attached to the space's messages are kept on its host: under Meatspace's own folder here, in
   * `~/.meatspace/attachments` on another host. Never in the space's folder, which is often a git repo.
   */
  async attachmentsDir(id: string): Promise<string> {
    const host = hostOf(this.spaces.get(id).settings);
    if (isMeatspaceHost(host)) return join(this.opts.attachments, id);
    await this.opts.wake?.(host);
    return this.workOn(host).attachmentsDir(id);
  }

  /** The files attached to the space's messages (see `attachmentsDir`), by name. */
  async attachmentFiles(id: string): Promise<SpaceFiles> {
    const host = hostOf(this.spaces.get(id).settings);
    const dir = await this.attachmentsDir(id);
    return this.workOn(host).files(dir);
  }

  /** The files in the space's folder, made first if it's Auto and doesn't have one yet (see `ensure`). */
  ensureFiles(id: string): SpaceFiles {
    const host = hostOf(this.spaces.get(id).settings);
    const files = this.files(id);
    if (files) return files;
    if (!isMeatspaceHost(host))
      throw new FolderError(`the space has no folder on ${host} yet: pick one in its settings`);
    return localFiles(this.ensure(id));
  }

  /**
   * The folders Meatspace made for these spaces, on whichever host, that are still there, and whether each has
   * anything in it: what deleting their files removes. An Existing folder is never Meatspace's to delete. The folders
   * on a host that can't be reached are left out, so they stay.
   */
  async madeFolders(ids: Iterable<string>): Promise<(MadeFolder & { hasFiles: boolean })[]> {
    const made = [...ids].flatMap((id) => madeFolder(this.spaces.get(id)) ?? []);
    const found = await Promise.all(
      made.map(async (folder) => {
        const state = await this.state(folder).catch((e) =>
          console.error(`checking a space's folder on ${folder.host}:`, e),
        );
        return state && state !== "missing" ? [{ ...folder, hasFiles: state === "files" }] : [];
      }),
    );
    return found.flat();
  }

  /** Removes the folders with everything in them, on their hosts; a worktree is taken out of its repo too (its branch stays). */
  async remove(folders: MadeFolder[]) {
    for (const folder of folders) {
      if (folder.kind === "new-worktree")
        await this.onHost(folder, (work) => work.removeWorktree(folder)).catch((e) =>
          console.error("removing a worktree:", e),
        );
      // Also what's left of a worktree whose repo is gone or no longer knows it.
      await this.onHost(folder, (work) => work.removeFolder(folder.path)).catch((e) =>
        console.error("removing a space's folder:", e),
      );
    }
  }

  /**
   * What deleting a space does by default to the folders Meatspace made for it (without the explicit delete-files
   * choice): a worktree with nothing to lose (see `unsafeWorktree`) is removed with its branch, and an empty Auto
   * folder is removed; everything else stays. Returns the folders kept with why (so the delete can say so), and
   * `done`, the removal itself, which can be slow (node_modules), so the caller needn't wait for it.
   */
  async tidy(folders: MadeFolder[]): Promise<{ kept: { path: string; reason: string }[]; done: Promise<void> }> {
    const kept: { path: string; reason: string }[] = [];
    const removals: (() => Promise<void>)[] = [];
    for (const folder of folders) {
      try {
        if (folder.kind === "new-worktree") {
          const reason = await this.onHost(folder, (work) => work.unsafeWorktree(folder));
          if (reason) kept.push({ path: folder.path, reason });
          else
            removals.push(async () => {
              await this.remove([folder]);
              await this.onHost(folder, (work) => work.deleteBranch(folder)).catch((e) =>
                console.error("deleting a worktree's branch:", e),
              );
            });
        } else if (folder.kind === "auto" && (await this.state(folder)) === "empty")
          removals.push(() => this.remove([folder]));
      } catch (e) {
        kept.push({ path: folder.path, reason: `couldn't check it: ${e instanceof Error ? e.message : e}` });
      }
    }
    const done = (async () => {
      for (const remove of removals) await remove().catch((e) => console.error("tidying a space's folder:", e));
    })();
    return { kept, done };
  }

  private state(folder: MadeFolder) {
    return this.onHost(folder, (work) => work.folderState(folder.path));
  }

  /** Does something on the folder's host; a rejection, never a throw, if it can't be reached. */
  private async onHost<T>({ host }: MadeFolder, run: (work: HostWork) => Promise<T>): Promise<T> {
    await this.opts.wake?.(host);
    return run(this.workOn(host));
  }

  private workOn(host: string): HostWork {
    return isMeatspaceHost(host) ? HERE : this.opts.remote(host).work;
  }

  /**
   * The space's folder on this machine if it has one yet (see `existing`); undefined for an Auto space that has
   * none, FolderError for one on another host.
   */
  folder(id: string): string | undefined {
    const space = this.spaces.get(id);
    this.localOnly(hostOf(space.settings));
    return this.existing(space);
  }

  /**
   * The space's folder on its host if it has one yet, checked now, as it may have changed since. An
   * Existing folder must still be allowed on its host; the folders Meatspace made are its own,
   * wherever the root is now (one here still a real folder; another host checks its own as it's used).
   */
  private existing({ settings }: Space): string | undefined {
    const { folder } = settings;
    const host = hostOf(settings);
    if (!folder?.path) return undefined;
    if (folder.kind === "existing") return this.opts.resolveFolder(folder.path, host);
    return isMeatspaceHost(host) ? ownFolder(folder.path) : folder.path;
  }

  private make(space: Space): string {
    const path = this.makeFlatFolder(space.name);
    this.spaces.setFolder(space.id, { kind: "auto", path });
    return path;
  }

  /** A new empty folder under the spaces root, named after the space plus a short id. */
  private makeFlatFolder(name: string): string {
    const spacesRoot = this.opts.root();
    mkdirSync(spacesRoot, { recursive: true, mode: 0o700 });
    const root = realpathSync(spacesRoot);
    const base = slug(name, "space");
    for (;;) {
      const path = join(root, `${base}-${randomBytes(2).toString("hex")}`);
      try {
        mkdirSync(path, { mode: 0o700 });
        return path;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
  }

  /** For what works only with folders on this machine (e.g. making an Auto one). */
  private localOnly(host: string) {
    if (!isMeatspaceHost(host))
      throw new FolderError(`the space's folder is on ${host}, and this works only with folders here`);
  }
}

/** The folders to remember when the space leaves its host: the one it has there with those of the hosts before. */
export function foldersLeft(settings: SpaceSettings): SpaceSettings["folders"] {
  const { folder, folders } = settings;
  return folder?.path ? { ...folders, [hostOf(settings)]: folder } : folders;
}

/** The folder Meatspace made for the space, on its host, if it has one. */
export function madeFolder({ settings }: Space): MadeFolder | undefined {
  const { folder } = settings;
  return folder?.path && folder.kind !== "existing"
    ? { ...folder, path: folder.path, host: hostOf(settings) }
    : undefined;
}

/** Makes `path` a new git repo. */
async function newRepo(work: HostWork, path: string): Promise<SpaceFolder> {
  await work.initRepo(path);
  return { kind: "new-repo", path };
}

/**
 * Makes `path` a worktree of `repo` (both on the same host) on a new branch named after the space, cut from `from`; the
 * folder's name (the space's plus its short id) if that name is taken, e.g. by `fix/login` for "Fix".
 */
async function worktree(work: HostWork, repo: string, from: string, name: string, path: string): Promise<SpaceFolder> {
  const named = slug(name, "space");
  const branch = (await work.branchNameFree(repo, named)) ? named : basename(path);
  const made: Worktree = { path, repo, branch };
  await work.addWorktree(made, from);
  return { kind: "new-worktree", ...made };
}

/** A folder Meatspace made, as it was made: still a real folder at its real path, not something swapped in for it. */
function ownFolder(path: string): string {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory())
    throw new FolderError(`${path} isn't a folder any more`);
  return path;
}
