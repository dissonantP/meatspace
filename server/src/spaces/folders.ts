import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type CreateSpaceRequest,
  HOME_SPACE_ID,
  LOCAL_HOST,
  type Space,
  type SpaceFolder,
  type UpdateSpaceRequest,
} from "@meatspace/shared";
import { type CommandPrefix, quote, sh } from "../agents/host-exec";
import { FolderError } from "../agents/registry";
import { slug } from "../slug";
import { addWorktree, branchNameFree, deleteBranch, initRepo, mainBranch, removeWorktree, unsafeWorktree } from "./git";
import { remoteFiles } from "./remote-files";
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
   * What runs commands on another host and the folder new git repos and worktrees there are made in (its first
   * allowed folder); FolderError if nothing can run commands there.
   */
  remote: (host: string) => { prefix: CommandPrefix; root: string };
};

/** Where a New git repo or New worktree is made: the host's command prefix (none here), and how to make its folder. */
type Maker = { prefix: CommandPrefix; makeFolder: (name: string) => Promise<string> };

/**
 * Spaces' working folders. An Auto space gets a flat folder under the spaces root, named after the
 * space plus a short id, the first time one is needed; it never moves, so renaming or moving the
 * space, or changing the spaces root, doesn't change it. An Existing folder is any folder allowed
 * on the space's host. A New git repo or New worktree is a flat folder too, made with the space; on another host
 * it's made in the host's first allowed folder, with git run through the host's command prefix.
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
      const path = this.opts.resolveFolder(folder.path, settings.host);
      return this.spaces.create({ ...req, settings: { ...settings, folder: { kind: "existing", path } } });
    }
    if (folder?.kind === "auto")
      return this.allocated(this.spaces.create({ ...req, settings: { ...settings, folder } }));
    if (folder?.kind !== "new-repo" && folder?.kind !== "new-worktree") return this.spaces.create({ ...req, settings });
    // Everything that can be refused is checked before anything is made.
    const { prefix, makeFolder } = this.maker(settings.host);
    this.spaces.checkName(req.parentId ?? HOME_SPACE_ID, req.name.trim());
    const repo = folder.kind === "new-worktree" ? this.opts.resolveFolder(folder.repo, settings.host) : undefined;
    const base = repo && { repo, from: await mainBranch(prefix, repo) };
    const path = await makeFolder(req.name);
    const made = await (base ? worktree(prefix, base.repo, base.from, req.name, path) : newRepo(prefix, path)).catch(
      async (e) => {
        await removeFolder(prefix, path).catch((err) => console.error("removing a folder:", err));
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
    const { folder, host = LOCAL_HOST } = space.settings;
    if (folder?.kind !== "auto" || folder.path || host !== LOCAL_HOST) return space;
    this.make(space);
    return this.spaces.get(space.id);
  }

  /** How a New git repo or New worktree is made on `host`: in a flat folder here, or in the host's first root there. */
  private maker(host = LOCAL_HOST): Maker {
    if (host === LOCAL_HOST) return { prefix: [], makeFolder: async (name) => this.makeFlatFolder(name) };
    const { prefix, root } = this.opts.remote(host);
    return {
      prefix,
      // mktemp makes it owner-only, with a name no other folder has.
      makeFolder: (name) => sh(prefix, `mktemp -d ${quote(root)}/${quote(slug(name, "space"))}-XXXXXX`),
    };
  }

  /**
   * The change to store, checked: a new name must be free among its siblings, a new host one of the hosts, and a picked folder allowed
   * on the space's host, as its real path. Moving to another host without picking a folder starts
   * the space from Auto there, since its folder is on the old host. Nothing is changed yet.
   */
  checked(id: string, { name, settings = {} }: UpdateSpaceRequest): SpaceChange {
    const { folder, ...rest } = settings;
    const { parentId, settings: old } = this.spaces.get(id);
    if (name && parentId !== null) this.spaces.checkName(parentId, name, id);
    const host = rest.host ?? old.host;
    if (rest.host !== undefined) this.opts.checkHost(rest.host);
    if (rest.siteFolder && !old.siteFolder) throw new BadSpaceChangeError("the space has no site yet: create it first");
    const moved = (host ?? LOCAL_HOST) !== (old.host ?? LOCAL_HOST);
    // Choosing Auto again keeps the folder it has: it never moves.
    const keeps = folder?.kind === "auto" && !moved && old.folder?.kind === "auto" && old.folder.path;
    const picked = keeps ? undefined : (folder ?? (moved ? { kind: "auto" as const } : undefined));
    const resolved =
      picked?.kind === "existing" ? { ...picked, path: this.opts.resolveFolder(picked.path, host) } : picked;
    return { ...(name && { name }), settings: { ...rest, ...(resolved && { folder: resolved }) } };
  }

  /** The space's folder, made first if it's Auto and doesn't have one yet (e.g. when its agent starts). */
  ensure(id: string): string {
    const space = this.spaces.get(id);
    this.localOnly(space.settings.host);
    return this.existing(space) ?? this.make(space);
  }

  /**
   * Where the space's agent works: an Existing folder, or one Meatspace made on another host (the agent's host checks
   * it as the agent starts), else the folder Meatspace made for it here. An Auto space with no folder yet gets one
   * made first, on its own host (on another host, in the host's first allowed folder).
   */
  async agentFolder(id: string): Promise<string> {
    const space = this.spaces.get(id);
    const { folder, host = LOCAL_HOST } = space.settings;
    if (folder?.path && (folder.kind === "existing" || host !== LOCAL_HOST)) return folder.path;
    if (host === LOCAL_HOST) return this.ensure(id);
    const path = await this.maker(host).makeFolder(space.name);
    this.spaces.setFolder(id, { kind: "auto", path });
    return path;
  }

  onAnotherHost(id: string): boolean {
    return (this.spaces.get(id).settings.host ?? LOCAL_HOST) !== LOCAL_HOST;
  }

  /** The space's docs by name, in name order; an Auto space with no folder yet has none. */
  async docs(id: string): Promise<string[]> {
    return (await this.files(id)?.docTree())?.docs ?? [];
  }

  /**
   * The files in the space's folder, on whichever host it is, if it has a folder yet (see `existing`);
   * undefined for an Auto space that has none. Another host's are reached through its command prefix.
   */
  files(id: string): SpaceFiles | undefined {
    const space = this.spaces.get(id);
    const { host = LOCAL_HOST } = space.settings;
    const path = this.existing(space);
    if (path === undefined) return undefined;
    return host === LOCAL_HOST ? localFiles(path) : remoteFiles(this.opts.remote(host).prefix, path);
  }

  /**
   * Where the files attached to the space's messages are kept on its host: under Meatspace's own folder here, in
   * `~/.meatspace/attachments` on another host. Never in the space's folder, which is often a git repo.
   */
  async attachmentsDir(id: string): Promise<string> {
    const { host = LOCAL_HOST } = this.spaces.get(id).settings;
    if (host === LOCAL_HOST) return join(this.opts.attachments, id);
    const home = await sh(this.opts.remote(host).prefix, 'printf %s "$HOME"');
    return `${home}/.meatspace/attachments/${id}`;
  }

  /** The files attached to the space's messages (see `attachmentsDir`), by name. */
  async attachmentFiles(id: string): Promise<SpaceFiles> {
    const { host = LOCAL_HOST } = this.spaces.get(id).settings;
    const dir = await this.attachmentsDir(id);
    return host === LOCAL_HOST ? localFiles(dir) : remoteFiles(this.opts.remote(host).prefix, dir);
  }

  /** The files in the space's folder, made first if it's Auto and doesn't have one yet (see `ensure`). */
  ensureFiles(id: string): SpaceFiles {
    const { host = LOCAL_HOST } = this.spaces.get(id).settings;
    const files = this.files(id);
    if (files) return files;
    if (host !== LOCAL_HOST) throw new FolderError(`the space has no folder on ${host} yet: pick one in its settings`);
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
        const p = quote(folder.path);
        const script = `if [ -d ${p} ] && [ ! -L ${p} ]; then if [ -n "$(ls -A ${p})" ]; then echo files; else echo empty; fi; fi`;
        const state = await this.onHost(folder.host, (prefix) => sh(prefix, script)).catch((e) =>
          console.error(`checking a space's folder on ${folder.host}:`, e),
        );
        return state ? [{ ...folder, hasFiles: state === "files" }] : [];
      }),
    );
    return found.flat();
  }

  /** Removes the folders with everything in them, on their hosts; a worktree is taken out of its repo too (its branch stays). */
  async remove(folders: MadeFolder[]) {
    for (const folder of folders) {
      if (folder.kind === "new-worktree")
        await this.onHost(folder.host, (prefix) => removeWorktree(prefix, folder.repo, folder.path)).catch((e) =>
          console.error("removing a worktree:", e),
        );
      // Also what's left of a worktree whose repo is gone or no longer knows it.
      await this.onHost(folder.host, (prefix) => removeFolder(prefix, folder.path)).catch((e) =>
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
          const reason = await this.onHost(folder.host, (p) =>
            unsafeWorktree(p, folder.repo, folder.path, folder.branch),
          );
          if (reason) kept.push({ path: folder.path, reason });
          else
            removals.push(async () => {
              await this.remove([folder]);
              await this.onHost(folder.host, (p) => deleteBranch(p, folder.repo, folder.branch)).catch((e) =>
                console.error("deleting a worktree's branch:", e),
              );
            });
        } else if (folder.kind === "auto" && !(await this.hasThings(folder)))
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

  /** Whether the made folder has anything in it (a missing one counts as having something, so it's left alone). */
  private async hasThings(folder: MadeFolder): Promise<boolean> {
    const p = quote(folder.path);
    const state = await this.onHost(folder.host, (prefix) =>
      sh(prefix, `if [ -d ${p} ] && [ ! -L ${p} ] && [ -z "$(ls -A ${p})" ]; then echo empty; else echo files; fi`),
    );
    return state !== "empty";
  }

  /** Runs `run` with what runs commands on `host` (none here); fails with FolderError if nothing can there. */
  private async onHost<T>(host: string, run: (prefix: CommandPrefix) => Promise<T>): Promise<T> {
    return run(host === LOCAL_HOST ? [] : this.opts.remote(host).prefix);
  }

  /**
   * The space's folder on this machine if it has one yet (see `existing`); undefined for an Auto space that has
   * none, FolderError for one on another host.
   */
  folder(id: string): string | undefined {
    const space = this.spaces.get(id);
    this.localOnly(space.settings.host);
    return this.existing(space);
  }

  /**
   * The space's folder on its host if it has one yet, checked now, as it may have changed since. An
   * Existing folder must still be allowed on its host; the folders Meatspace made are its own,
   * wherever the root is now (one here still a real folder; another host checks its own as it's used).
   */
  private existing({ settings: { folder, host = LOCAL_HOST } }: Space): string | undefined {
    if (!folder?.path) return undefined;
    if (folder.kind === "existing") return this.opts.resolveFolder(folder.path, host);
    return host === LOCAL_HOST ? ownFolder(folder.path) : folder.path;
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
  private localOnly(host = LOCAL_HOST) {
    if (host !== LOCAL_HOST)
      throw new FolderError(`the space's folder is on ${host}, and this works only with folders here`);
  }
}

/** The folder Meatspace made for the space, on its host, if it has one. */
export function madeFolder({ settings: { folder, host = LOCAL_HOST } }: Space): MadeFolder | undefined {
  return folder?.path && folder.kind !== "existing" ? { ...folder, path: folder.path, host } : undefined;
}

/** Removes the folder at `path` with everything in it, on the host `prefix` reaches. */
const removeFolder = (prefix: CommandPrefix, path: string) => sh(prefix, `rm -rf -- ${quote(path)}`);

/** Makes `path` a new git repo. */
async function newRepo(prefix: CommandPrefix, path: string): Promise<SpaceFolder> {
  await initRepo(prefix, path);
  return { kind: "new-repo", path };
}

/**
 * Makes `path` a worktree of `repo` (both on the host `prefix` reaches) on a new branch named after the space, cut from `from`; the
 * folder's name (the space's plus its short id) if that name is taken, e.g. by `fix/login` for "Fix".
 */
async function worktree(
  prefix: CommandPrefix,
  repo: string,
  from: string,
  name: string,
  path: string,
): Promise<SpaceFolder> {
  const named = slug(name, "space");
  const branch = (await branchNameFree(prefix, repo, named)) ? named : basename(path);
  await addWorktree(prefix, repo, path, branch, from);
  return { kind: "new-worktree", path, repo, branch };
}

/** A folder Meatspace made, as it was made: still a real folder at its real path, not something swapped in for it. */
function ownFolder(path: string): string {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory())
    throw new FolderError(`${path} isn't a folder any more`);
  return path;
}
