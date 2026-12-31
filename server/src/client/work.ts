import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { ACCOUNTS_OFF, IGNORED_IN_NAMES, SpaceId } from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { FolderError, resolveWorkingFolder } from "../agents/registry";
import { accountsHere, noAccounts } from "../claude-accounts/here";
import type { AccountsWork } from "../hosts/work";
import { commandWork, type Worktree } from "../hosts/work";
import { withQuery } from "../http";
import { type Api, FILES, failureOf, type MachineRecords, type Outcome, RECORDS, WORK } from "../machines/work-api";
import { checkVersionOf, followed } from "../spaces/docs";
import { fileIn } from "../spaces/files";
import { localFiles, type SpaceFiles } from "../spaces/space-files";
import { versionOf } from "../version";

// The server may be hacked, or talked into something, so nothing here takes its word for a path.

/**
 * Git as the server's requests run it: a repo's own settings and hooks can run any command, and the server can write
 * files in the folders here. So no hooks, no monitor, and no repo that's just a folder with a repo's files in it.
 */
const GIT_SETTINGS = { "safe.bareRepository": "explicit", "core.hooksPath": "/dev/null", "core.fsmonitor": "false" };
const settings = Object.entries(GIT_SETTINGS);
export const GIT_ENV = {
  GIT_CONFIG_COUNT: String(settings.length),
  ...Object.fromEntries(
    settings.flatMap(([key, value], i) => [
      [`GIT_CONFIG_KEY_${i}`, key],
      [`GIT_CONFIG_VALUE_${i}`, value],
    ]),
  ),
};
const gitEnv = Object.entries(GIT_ENV).map(([name, value]) => `${name}=${value}`);

/** What git, the agent CLIs, a Site's pages and this client have programs run from. A worktree Claude made is a folder like any other. */
const SETTINGS = [".git", ".claude", ".codex", ".mcp.json", "commands.json", "meatspace-client"];

// What some file systems leave out of a name, `.git` with one in it being `.git` to them, is taken out first.
/** Refuses to change what can have a program run without anyone being asked: settings, hooks and tools of git and the agent CLIs, and a Site's commands. */
export function notSettings(path: string) {
  const parts = path.split("/").map((part) => part.replace(IGNORED_IN_NAMES, "").toLowerCase());
  const own = parts.findIndex(
    (part, i) => SETTINGS.includes(part) && !(part === ".claude" && parts[i + 1] === "worktrees"),
  );
  if (own >= 0)
    throw new FolderError(`${path.split("/")[own]} can only be changed on the machine itself, or by its agent`);
}

type FilesApi = Api<typeof FILES> & Pick<SpaceFiles, "fileResponse">;

/** What the server can ask about folders, files and repos on this machine: only in `folders`, and the `attachments`. */
export function workHere(
  folders: readonly string[],
  attachments: string,
  accounts = noAccounts(ACCOUNTS_OFF),
  /** The config folder of a Meatspace installed here: it's not the one this client works for, which gets none of it. */
  installed: () => string | undefined = () => undefined,
) {
  // Git looks for a repo in the folders above too, but not above the allowed ones.
  const ceilings = `GIT_CEILING_DIRECTORIES=${folders.map((f) => dirname(f)).join(":")}`;
  const here = commandWork(["env", ceilings, ...gitEnv]);

  /** Refuses a path in the installed Meatspace's config folder, however it's reached. */
  function outside(path: string) {
    const folder = installed();
    if (folder === undefined) return;
    const [at, kept] = [realOf(path), realOf(folder)];
    if (at === kept || at.startsWith(kept + sep))
      throw new FolderError(`${path} is the config folder of the Meatspace on this machine`);
  }

  /** The real path of the folder, which must be in one of the allowed ones. */
  const allowed = (path: string) => {
    const at = resolveWorkingFolder(path, folders);
    outside(at);
    return at;
  };

  /** The path of a folder that's in an allowed one, and not one of those itself: it can be made or removed. */
  function within(path: string) {
    notSettings(path);
    const name = basename(path);
    if (name === "" || name === "." || name === "..") throw new FolderError(`${path} isn't a folder's path`);
    const at = join(allowed(dirname(path)), name);
    outside(at);
    const kept = installed();
    if (kept !== undefined && realOf(kept).startsWith(at + sep))
      throw new FolderError(`${path} holds the config folder of the Meatspace on this machine`);
    if (folders.some((f) => f === at || f.startsWith(at + sep)))
      throw new FolderError(`${path} is one of this machine's allowed folders`);
    return at;
  }

  /**
   * The real path of a repo's or worktree's top folder. Its `.git` is one the server can't have made, where git itself
   * would also take a folder above for the repo, or (before 2.38) one with a repo's files in it.
   */
  function repoAt(path: string) {
    const at = allowed(path);
    if (!lstatSync(join(at, ".git"), { throwIfNoEntry: false }))
      throw new FolderError(`${path} isn't a git repo's top folder`);
    return at;
  }

  const repoOf = ({ repo, path, branch }: Worktree): Worktree => ({ repo: repoAt(repo), path: within(path), branch });

  /** `api`, each of its paths under `top` checked first. */
  function guarded(top: string, api: FilesApi): FilesApi {
    return new Proxy(api, {
      get(of, name: keyof FilesApi) {
        const call = of[name] as unknown;
        if (typeof call !== "function") return call;
        // What follows a path is what's written there, but for a move's.
        const paths = String(name).startsWith("move") ? 2 : 1;
        return async (...args: unknown[]) => {
          for (const path of args.slice(0, paths).flat()) if (typeof path === "string") outside(join(top, path));
          return call.apply(of, args);
        };
      },
    });
  }

  function files(root: string): FilesApi {
    const top = resolveWorkingFolder(root, [...folders, attachments]);
    outside(top);
    const inTop = localFiles(top);
    const changing = <A extends string[], R>(change: (...paths: A) => Promise<R>) => {
      return async (...paths: A) => {
        for (const path of paths) notSettings(join(top, path));
        return change(...paths);
      };
    };
    /**
     * The file at `path`; a link's own target if it's one, which must be in the allowed folders too. Unlike on the
     * server's machine, where the user's links lead anywhere: the server isn't the user here.
     */
    function target(path: string): { files: SpaceFiles; path: string } {
      const file = fileIn(top, path, false);
      const real = followed(file);
      outside(real);
      if (real === file) return { files: inTop, path };
      const folder = [top, ...folders, attachments].find((f) => real.startsWith(f + sep));
      if (!folder) throw new FolderError(`${path} is a link to a file outside this machine's allowed folders`);
      return { files: localFiles(folder), path: relative(folder, real) };
    }
    const isLink = (path: string) => lstatSync(join(top, path), { throwIfNoEntry: false })?.isSymbolicLink();
    const read = (path: string, follow = false) => {
      const at = follow ? target(path) : { files: inTop, path };
      return at.files.readText(at.path);
    };
    const readDoc = async (name: string, follow = false) => {
      if (!follow || !isLink(`${name}.md`)) return inTop.readDoc(name);
      const text = await read(`${name}.md`, true);
      return { name, text, version: versionOf(text) };
    };
    /** Writes through a link, as `target` finds it; a new file's folders are made. */
    const write = async (path: string, text: string) => {
      notSettings(join(top, path));
      if (!isLink(path)) return inTop.writeText(path, text);
      const at = target(path);
      notSettings(followed(join(top, path)));
      await at.files.writeText(at.path, text);
    };
    return guarded(top, {
      ...inTop,
      readDoc,
      async writeDoc(name, text, version) {
        if (version !== undefined) await checkVersionOf(name, async () => (await readDoc(name, true)).text, version);
        await write(`${name}.md`, text);
        return { name, text, version: versionOf(text) };
      },
      readText: async (path, follow) => read(path, follow),
      writeText: write,
      makeDocFolder: changing(inTop.makeDocFolder),
      moveDoc: changing(inTop.moveDoc),
      moveDocFolder: changing(inTop.moveDocFolder),
      removeDoc: changing(inTop.removeDoc),
      removeDocFolder: changing(inTop.removeDocFolder),
      makeFolder: changing(inTop.makeFolder),
      fileResponse: async (path, method, headers, follow = false) => {
        const at = follow ? target(path) : { files: inTop, path };
        return at.files.fileResponse(at.path, method, headers);
      },
    });
  }

  const each = <I, T>(items: I[], one: (item: I) => Promise<T>): Promise<Outcome<T>[]> =>
    Promise.all(items.map((item) => outcome(() => one(item))));

  const work: Api<typeof WORK> = {
    docTrees: (roots) => each(roots, (root) => files(root).docTree()),
    readDocs: (wanted) => each(wanted, ({ root, names }) => files(root).readDocs(names)),
    listFolders: async (path) => here.listFolders(folders, path),
    makeFolder: async (root, name) => here.makeFolder(allowed(root), name),
    async folderState(path) {
      // One that was removed has no real path to check.
      if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return "missing";
      return here.folderState(allowed(path));
    },
    async removeFolder(path) {
      const at = within(path);
      if (lstatSync(at, { throwIfNoEntry: false })) await here.removeFolder(at);
    },
    attachmentsDir: async (space) => join(attachments, SpaceId.parse(space)),
    initRepo: async (path) => here.initRepo(within(path)),
    mainBranch: async (repo) => here.mainBranch(repoAt(repo)),
    branchNameFree: async (repo, branch) => here.branchNameFree(repoAt(repo), branch),
    addWorktree: async (tree, from) => here.addWorktree(repoOf(tree), from),
    async unsafeWorktree(tree) {
      repoAt(tree.path);
      return here.unsafeWorktree(repoOf(tree));
    },
    removeWorktree: async (tree) => here.removeWorktree(repoOf(tree)),
    deleteBranch: async (tree) => here.deleteBranch({ ...tree, repo: repoAt(tree.repo) }),
    clis: async () => here.clis(),
    accountsList: async () => accounts.list(),
    accountsSwitch: async (id) => accounts.switch(id),
    accountsRemove: async (id) => accounts.remove(id),
  };
  return { work, files, allowed };
}

async function outcome<T>(run: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: await run() };
  } catch (e) {
    return failureOf(e);
  }
}

const FileQuery = z.object({ root: z.string(), path: z.string(), follow: z.literal("true").optional() });

/** `path` with its links followed, as far as it's there. */
export function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realOf(parent), basename(path));
  }
}

/** The requests in ../machines/work-api.ts. */
export function workRoutes(
  folders: readonly string[],
  attachments: string,
  records: MachineRecords & { accountChanged?(): void },
  /** Whether the machine's owner lets Meatspace switch Claude's accounts here. */
  claudeAccounts = false,
  installed?: () => string | undefined,
) {
  const here = claudeAccounts ? accountsHere() : noAccounts(ACCOUNTS_OFF);
  // A login made by hand there changes what usage counts, like a switch.
  let live: string | undefined;
  const accounts: AccountsWork = {
    ...here,
    async list() {
      const found = await here.list();
      const now = found.accounts.find((account) => account.live)?.id;
      if (now && live && now !== live) records.accountChanged?.();
      live = now ?? live;
      return found;
    },
    async switch(id) {
      await here.switch(id);
      records.accountChanged?.();
    },
  };
  const { work, files } = workHere(folders, attachments, accounts, installed);
  /** Answers with the result of a call in `calls`, its arguments checked against its schema. */
  async function answer(
    c: Context,
    call: { args: z.ZodType<unknown[]> } | undefined,
    run: (args: unknown[]) => unknown,
  ) {
    if (!call) return c.json({ error: "this machine's client doesn't know that request: update it" }, 404);
    const args = call.args.safeParse(await c.req.json().catch(() => undefined));
    if (!args.success) return c.json({ error: "the request's arguments aren't right" }, 400);
    const result = await run(args.data);
    return result === undefined ? c.body(null, 204) : c.json(result as object);
  }
  const named = <T extends object>(all: T, name: string) =>
    Object.hasOwn(all, name) ? (all[name as keyof T] as { args: z.ZodType<unknown[]> }) : undefined;
  const run = (api: object, name: string, args: unknown[]) =>
    (api as Record<string, (...a: unknown[]) => unknown>)[name]?.(...args);

  return new Hono()
    .onError((e, c) => c.json(failureOf(e), 400))
    .get("/file", withQuery(FileQuery), async (c) => {
      const { root, path, follow } = c.var.query;
      return files(root).fileResponse(path, c.req.method, {}, follow !== undefined);
    })
    .post("/files/:call", (c) => {
      const name = c.req.param("call");
      const call = named(FILES, name);
      const Rooted = z.tuple([z.string()], z.unknown());
      return answer(c, call && { args: Rooted as z.ZodType<unknown[]> }, ([root, ...rest]) => {
        const args = call?.args.parse(rest) ?? [];
        return run(files(String(root)), name, args);
      });
    })
    .post("/records/:call", (c) => {
      const name = c.req.param("call");
      return answer(c, named(RECORDS, name), (args) => run(records, name, args));
    })
    .post("/:call", (c) => {
      const name = c.req.param("call");
      return answer(c, named(WORK, name), (args) => run(work, name, args));
    });
}
