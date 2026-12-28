import {
  AccountId,
  AgentCliStatus,
  ClaudeAccountList,
  DocFile,
  DocFolderContents,
  DocTree,
  FileEntry,
  FinishedAgents,
  FolderListing,
  SessionWork,
  SpaceId,
  Usage,
} from "@meatspace/shared";
import { z } from "zod";
import { EndedTasks } from "../agents/async-tasks";
import { FolderError } from "../agents/registry";
import { AccountError } from "../claude-accounts/files";
import { DocExistsError, DocNotFoundError, StaleDocError } from "../spaces/docs";
import { NotTextError } from "../spaces/files";
import { TerminalRequestError } from "../terminals/backend";
import { TokensUsed } from "../usage/space-usage";
import { AnswerError } from "./link";

// What the server asks a client for besides agents (../hosts/work.ts), each a `POST` with its arguments as a JSON array:
//
//   /work/<call>           what's in WORK
//   /work/files/<call>     what's in FILES, about the folder that is the first argument
//   /work/records/<call>   what's in RECORDS
//
// and `GET` or `HEAD /work/file?root=…&path=…&follow=…` for a file's bytes. The only command the server names is a scheduled
// one (./commands-api.ts). The client checks every path against its own folders, whatever the server has checked.

type Call<A extends unknown[] = unknown[], R = unknown> = { args: z.ZodType<A>; result: z.ZodType<R> };
const call = <A extends unknown[], R>(args: z.ZodType<A>, result: z.ZodType<R>): Call<A, R> => ({ args, result });

/** The calls as functions. */
export type Api<T> = { [K in keyof T]: T[K] extends Call<infer A, infer R> ? (...args: A) => Promise<R> : never };

const text = z.string();
const follow = z.boolean().optional();
const nothing = z.undefined().transform(() => undefined) as unknown as z.ZodType<void>;
const Path = z.string().startsWith("/");
const Worktree = z.object({ repo: Path, path: Path, branch: z.string() });

/** A failure as it's sent, by a name for the ones a caller tells apart. */
export const Failure = z.object({ error: z.string(), kind: z.string().optional() });
export type Failure = z.infer<typeof Failure>;

const KINDS: Record<string, new (message: string) => Error> = {
  folder: FolderError,
  "no-doc": DocNotFoundError,
  "doc-exists": DocExistsError,
  stale: StaleDocError,
  "not-text": NotTextError,
  terminal: TerminalRequestError,
  account: AccountError,
};

export function failureOf(e: unknown): Failure {
  const error = e instanceof Error ? e.message : String(e);
  const kind = Object.keys(KINDS).find((k) => e instanceof (KINDS[k] as (typeof KINDS)[string]));
  return { error, ...(kind && { kind }) };
}

/** The error a failure was, or a plain one: the machine was reached, so it isn't a HostError. */
export const errorOf = ({ error, kind }: Failure): Error =>
  new ((kind !== undefined && Object.hasOwn(KINDS, kind) && KINDS[kind]) || Error)(error);

/** `run`, failing as it would here for a failure the client gave a name. */
export async function asHere<T>(run: Promise<T>): Promise<T> {
  try {
    return await run;
  } catch (e) {
    // An older client that doesn't know the request says so with a 404, which stays the host's own failure.
    if (e instanceof AnswerError && e.status !== 404)
      throw errorOf({ error: e.message, ...(e.kind && { kind: e.kind }) });
    throw e;
  }
}

/** One of many asked for at once: what it is, or why there's none. */
export type Outcome<T> = { ok: T } | Failure;
const outcomes = <T>(ok: z.ZodType<T>) => z.array(z.union([z.object({ ok }), Failure])) as z.ZodType<Outcome<T>[]>;

export const FILES = {
  docTree: call(z.tuple([]), DocTree),
  readDoc: call(z.tuple([text, follow]), DocFile),
  writeDoc: call(z.tuple([text, text, text.optional()]), DocFile),
  makeDocFolder: call(z.tuple([text]), nothing),
  moveDoc: call(z.tuple([text, text]), nothing),
  moveDocFolder: call(z.tuple([text, text]), nothing),
  removeDoc: call(z.tuple([text]), nothing),
  removeDocFolder: call(z.tuple([text]), nothing),
  docFolderContents: call(z.tuple([text]), DocFolderContents),
  listFiles: call(z.tuple([text]), z.array(FileEntry)),
  readText: call(z.tuple([text, follow]), text),
  writeText: call(z.tuple([text, text]), nothing),
  kind: call(z.tuple([text]), z.enum(["folder", "file", "other"]).optional()),
  makeFolder: call(z.tuple([text]), nothing),
  readDocs: call(z.tuple([z.array(text)]), z.array(text)),
};

export const WORK = {
  docTrees: call(z.tuple([z.array(Path)]), outcomes(DocTree)),
  readDocs: call(z.tuple([z.array(z.object({ root: Path, names: z.array(text) }))]), outcomes(z.array(text))),
  listFolders: call(z.tuple([text.optional()]), FolderListing),
  makeFolder: call(z.tuple([Path, text]), Path),
  folderState: call(z.tuple([Path]), z.enum(["files", "empty", "missing"])),
  removeFolder: call(z.tuple([Path]), nothing),
  attachmentsDir: call(z.tuple([SpaceId]), Path),
  initRepo: call(z.tuple([Path]), nothing),
  mainBranch: call(z.tuple([Path]), text),
  branchNameFree: call(z.tuple([Path, text]), z.boolean()),
  addWorktree: call(z.tuple([Worktree, text]), nothing),
  unsafeWorktree: call(z.tuple([Worktree]), text.optional()),
  removeWorktree: call(z.tuple([Worktree]), nothing),
  deleteBranch: call(z.tuple([Worktree]), nothing),
  clis: call(z.tuple([]), z.array(AgentCliStatus)),
  accountsList: call(z.tuple([]), ClaudeAccountList),
  accountsSwitch: call(z.tuple([AccountId]), nothing),
  accountsRemove: call(z.tuple([AccountId]), nothing),
};

/** Of a session on another machine, which is always one: it's looked up as a file's name there. */
const SessionId = z.guid();

/** What the agent CLIs there keep about their sessions, read by the same code as this machine's own. */
export const RECORDS = {
  /** Which of these background tasks of the session ended. */
  endedTasks: call(z.tuple([SessionId, z.array(text)]), EndedTasks),
  sessionWork: call(z.tuple([SessionId]), SessionWork),
  finishedAgents: call(z.tuple([SessionId, text]), FinishedAgents),
  /** The limits of the plan the CLI is logged in with there. */
  planUsage: call(z.tuple([AgentCliStatus.shape.id]), Usage),
  tokensUsed: call(z.tuple([z.array(SessionId)]), TokensUsed),
};
export type MachineRecords = Api<typeof RECORDS>;
