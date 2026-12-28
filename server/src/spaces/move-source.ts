import { existsSync, realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AbsolutePath, SpaceId } from "@meatspace/shared";
import { z } from "zod";
import { projectName, transcriptPath, writeMovedTranscript } from "../agents/transcripts";
import { contentsOf, gitDirs, ownGitFolder, repoOf, type State, stateOf, tarOf } from "./folder-copy";

// What a move reads on the machine the space leaves. Meatspace's own machine does it itself; another one's client does
// the same there (`meatspace-client move-source`), started over the user's own SSH.

const SessionId = z.string().regex(/^[\w-]{1,100}$/);

export const SourceRequest = z.discriminatedUnion("kind", [
  /** What the move needs to know of these folders, chats and attachments. */
  z.object({
    kind: z.literal("look"),
    folders: z.array(AbsolutePath),
    sessions: z.array(SessionId),
    spaces: z.array(SpaceId),
  }),
  z.object({ kind: z.literal("state"), folder: AbsolutePath }),
  /** A tar of a folder's files, or of the git repo it gets a copy of when other folders share its repo. */
  z.object({ kind: z.literal("files"), folder: AbsolutePath }),
  z.object({ kind: z.literal("repo"), folder: AbsolutePath }),
  /** A tar of Claude Code's notes for the folder and of its sessions' transcripts, as they're to be at `to`. */
  z.object({
    kind: z.literal("chat"),
    folder: AbsolutePath,
    to: AbsolutePath,
    sessions: z.array(z.object({ id: SessionId, cwd: z.string() })),
  }),
  z.object({ kind: z.literal("attachments"), space: SpaceId }),
]);
export type SourceRequest = z.infer<typeof SourceRequest>;
export type TarRequest = Extract<SourceRequest, { kind: "files" | "repo" | "chat" | "attachments" }>;

// What another machine says of itself is bounded: it's shown to the user, and decides what may be sent.
const Count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const Files = z.number().int().nonnegative().max(5_000_000);
const Said = z.string().max(2_000);
export const FolderLook = z.object({
  files: Files,
  bytes: Count,
  skipped: z.array(Said),
  gitFiles: z.array(Said),
  /** It gets a repo of its own there, from the one it shares. */
  shared: z.boolean(),
  blocker: Said.optional(),
  warning: Said.optional(),
  memory: z.boolean(),
});
export type FolderLook = z.infer<typeof FolderLook>;
export const Look = z.object({
  /** By the folder asked about; why it can't be read otherwise. */
  folders: z.record(z.string(), z.union([FolderLook, z.object({ error: Said })])),
  /** The sessions that have a transcript here. */
  chats: z.array(z.string()),
  /** The spaces that have attachments here, with how big they are. */
  attachments: z.record(z.string(), z.object({ files: Files, bytes: Count })),
  /** The user's global instructions and skills that are here. */
  has: z.array(z.enum(["CLAUDE.md", "skills"])),
});
export type Look = z.infer<typeof Look>;
export const StateSchema: z.ZodType<State> = z.object({ entries: z.record(z.string(), z.string()), git: z.string() });

export type SourceOptions = {
  claudeDir: string;
  attachments: string;
  /** Meatspace's own folders and the agent CLIs': a folder one of them is in never goes anywhere. */
  ownFolders: readonly string[];
  /** The real path of the folder; fails unless it may be read. */
  resolveFolder: (path: string) => string;
  /** A folder to make things in, on the way. */
  staging: string;
};

const GLOBAL = ["CLAUDE.md", "skills"] as const;
const saying = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const isIn = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

export async function look(o: SourceOptions, req: Extract<SourceRequest, { kind: "look" }>): Promise<Look> {
  const projects = join(o.claudeDir, "projects");
  const folders: Look["folders"] = {};
  for (const folder of req.folders) folders[folder] = await lookAt(o, folder).catch((e) => ({ error: saying(e) }));
  const attachments: Look["attachments"] = {};
  for (const space of req.spaces) {
    const dir = join(o.attachments, space);
    if (!existsSync(dir)) continue;
    const { files, bytes } = await contentsOf(dir);
    attachments[space] = { files, bytes };
  }
  return {
    folders,
    chats: req.sessions.filter((id) => transcriptPath(projects, id)),
    attachments,
    has: GLOBAL.filter((name) => existsSync(join(o.claudeDir, name))),
  };
}

async function lookAt(o: SourceOptions, folder: string): Promise<FolderLook> {
  const at = o.resolveFolder(folder);
  const own = o.ownFolders.filter((f) => existsSync(f)).map((f) => realpathSync(f));
  if (own.some((f) => isIn(f, at))) throw new Error("it has Meatspace's own files or the agents' logins in it");
  const [contents, repo] = [await contentsOf(at), await repoOf(at)];
  return {
    files: contents.files,
    bytes: contents.bytes + (repo.bytes ?? 0),
    skipped: contents.skipped,
    gitFiles: contents.gitFiles,
    shared: repo.kind === "shared",
    ...(repo.blocker && { blocker: repo.blocker }),
    ...(repo.warning && { warning: repo.warning }),
    memory: !!(await memoryOf(o, at)),
  };
}

export const state = (o: SourceOptions, folder: string) => stateOf(o.resolveFolder(folder));

/** Claude Code's notes for the folder, which a worktree has with its repo's own folder. */
async function memoryOf(o: SourceOptions, folder: string): Promise<string | undefined> {
  const common = await gitDirs(folder).then(
    (dirs) => [dirname(dirs.common)],
    () => [],
  );
  return [folder, ...common]
    .map((f) => join(o.claudeDir, "projects", projectName(f), "memory"))
    .find((m) => existsSync(m));
}

/** Writes the tar asked for to `out`, and ends it only once all of it is there. */
export async function writeTar(o: SourceOptions, req: TarRequest, out: Writable): Promise<void> {
  await mkdir(o.staging, { recursive: true, mode: 0o700 });
  const work = await mkdtemp(join(o.staging, "tar-"));
  try {
    const { from, without } = await gather(o, req, work);
    const tar = await tarOf(from, await contentsOf(from, without), join(work, "paths"));
    try {
      await pipeline(tar.stream, out, { end: false });
      await tar.done;
      out.end();
    } finally {
      tar.stop();
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** The folder the tar asked for is made of, put together in `work` if it isn't one that's there. */
async function gather(o: SourceOptions, req: TarRequest, work: string): Promise<{ from: string; without?: string }> {
  const made = join(work, "made");
  await mkdir(made);
  switch (req.kind) {
    case "files": {
      const from = o.resolveFolder(req.folder);
      return (await repoOf(from)).kind === "shared" ? { from, without: ".git" } : { from };
    }
    case "repo":
      await ownGitFolder(o.resolveFolder(req.folder), join(made, ".git"));
      return { from: made };
    case "attachments": {
      const from = join(o.attachments, req.space);
      return { from: existsSync(from) ? from : made };
    }
    case "chat": {
      await writeChat(o, req, made);
      return { from: made };
    }
  }
}

async function writeChat(o: SourceOptions, req: Extract<TarRequest, { kind: "chat" }>, out: string) {
  const folder = o.resolveFolder(req.folder);
  const memory = await memoryOf(o, folder);
  if (memory) await cp(memory, join(out, projectName(req.to), "memory"), { recursive: true });
  for (const { id, cwd } of req.sessions)
    await writeMovedTranscript(join(o.claudeDir, "projects"), id, {
      from: folder,
      to: req.to,
      out: join(out, projectName(movedCwd(folder, req.to, cwd))),
    });
  // Files only: a link in Claude Code's folder isn't the chat's.
  for (const entry of await readdir(out, { recursive: true, withFileTypes: true }))
    if (!entry.isFile() && !entry.isDirectory()) await rm(join(entry.parentPath, entry.name));
}

/** Where a session that worked in `cwd` works once its space's folder `from` is at `to`. */
export const movedCwd = (from: string, to: string, cwd: string) =>
  isIn(cwd, from) ? join(to, relative(from, cwd)) : to;
