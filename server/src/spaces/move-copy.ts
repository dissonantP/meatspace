import { PassThrough, Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import type { z } from "zod";
import { type CommandPrefix, quote } from "../agents/host-exec";
import { runThere } from "../machines/copy";
import { relayTar } from "../machines/relay";
import { mustBeSame, type State, type Tar } from "./folder-copy";
import {
  type FolderLook,
  Look,
  look,
  type SourceOptions,
  type SourceRequest,
  StateSchema,
  state,
  type TarRequest,
  writeTar,
} from "./move-source";

// A copy from any machine to any other goes through Meatspace's: what's read on the one is passed on to the other, which
// neither of them can reach itself.

/** The machine the files come from. */
export type MoveSource = {
  /** It's Meatspace's own, whose files are taken as they are. */
  trusted: boolean;
  look: (req: Omit<Extract<SourceRequest, { kind: "look" }>, "kind">) => Promise<Look>;
  state: (folder: string) => Promise<State>;
  tar: (req: TarRequest) => Tar;
};

export function localSource(options: SourceOptions): MoveSource {
  return {
    trusted: true,
    look: (req) => look(options, { kind: "look", ...req }),
    state: (folder) => state(options, folder),
    tar(req) {
      const stream = new PassThrough();
      const done = writeTar(options, req, stream).catch((e) => {
        stream.destroy(e);
        throw e;
      });
      done.catch(() => undefined);
      return { stream, done, stop: () => void stream.destroy(new Error("stopped")) };
    },
  };
}

/** What a machine says back is kept whole in memory; no honest answer is bigger. */
const MOST_ANSWER = 200 * 1024 * 1024;

/** Another machine, whose client reads its files, started over the user's own way to it (`prefix`). */
export function remoteSource(prefix: CommandPrefix, signal?: AbortSignal): MoveSource {
  const ask = (req: SourceRequest, output: PassThrough, stop?: AbortSignal) => {
    const signals = [signal, stop].filter((s) => !!s);
    return runThere(prefix, 'exec "$HOME/.local/bin/meatspace-client" move-source', {
      input: Readable.from([Buffer.from(JSON.stringify(req))]),
      output,
      ...(signals.length && { signal: AbortSignal.any(signals) }),
    });
  };
  const answer = async <T>(req: SourceRequest, schema: z.ZodType<T>): Promise<T> => {
    const output = new PassThrough();
    const stop = new AbortController();
    let size = 0;
    output.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MOST_ANSWER) stop.abort(new Error("the machine's answer is too big"));
    });
    const [said] = await Promise.all([buffer(output), ask(req, output, stop.signal)]);
    return schema.parse(JSON.parse(said.toString("utf8")));
  };
  return {
    trusted: false,
    look: (req) => answer({ kind: "look", ...req }, Look),
    state: (folder) => answer({ kind: "state", folder }, StateSchema),
    tar(req) {
      const stream = new PassThrough();
      const stop = new AbortController();
      const done = ask(req, stream, stop.signal).then(() => undefined);
      done.catch(() => undefined);
      return { stream, done, stop: () => stop.abort(new Error("stopped")) };
    },
  };
}

export type Copying = { signal?: AbortSignal; onBytes?: (bytes: number) => void };

type Part = Copying & {
  /** The folder there the tar is unpacked into, made if need be. */
  to: string;
  most: { bytes: number; entries: number };
  accept?: (path: string) => boolean;
  links?: boolean;
};

/** Copies one tar from the source to a folder on the machine `prefix` reaches. */
export async function copyPart(
  source: MoveSource,
  req: TarRequest,
  prefix: CommandPrefix,
  { to, most, accept, links, signal, onBytes }: Part,
) {
  signal?.throwIfAborted();
  const tar = source.tar(req);
  const relayed = relayTar(tar.stream, {
    trusted: source.trusted,
    most,
    ...(accept && { accept }),
    ...(links !== undefined && { links }),
  });
  /** What failed first: the others fail for having been stopped then. */
  let first: { error: unknown } | undefined;
  const watched = <T>(part: Promise<T>) =>
    part.catch((error) => {
      first ??= { error };
      tar.stop();
      relayed.output.destroy();
      throw error;
    });
  // Said with the folder: some mkdirs (uutils', on Ubuntu 26.04) leave it out.
  const make = `said=$(mkdir -p -- "$to" 2>&1) || { printf "can't make the folder (%s): %s\\n" "\${said##*: }" "$to" >&2; exit 1; }`;
  const script = `umask 077; to=${quote(to)}; ${make}; cd -- "$to" && tar -xpof -`;
  const [, , sent] = await Promise.allSettled([
    watched(tar.done),
    watched(
      runThere(prefix, script, { input: relayed.output, ...(signal && { signal }), ...(onBytes && { onBytes }) }),
    ),
    watched(relayed.done),
  ]);
  signal?.throwIfAborted();
  if (first) throw first.error;
  return (sent as PromiseFulfilledResult<Awaited<typeof relayed.done>>).value;
}

/** How much the other machine may send for what it said it has: files grow a little while they're looked at. */
export const mostFor = ({ files, bytes }: { files: number; bytes: number }) => ({
  bytes: bytes * 1.1 + 64 * 1024 * 1024,
  entries: files * 3 + 100_000,
});

/** Prints how many files and links are in the folder, and how many bytes the files have, on Linux and a Mac. */
const COUNT = [
  "find . \\( -type f -o -type l \\) -print0 | tr -dc '\\0' | wc -c | tr -d ' '",
  "find . -type f -exec ls -lnq {} + | awk '{ s += $5 } END { printf \"%.0f\\n\", s }'",
].join("; ");

const inGit = (path: string) => path === ".git" || path.startsWith(".git/");

/**
 * Gives the folder `to` there, copied inside another, a repo of its own in place of the worktree `from` is. Returns what
 * was left behind of it, and a check that fails once `from` isn't as it was any more.
 */
export async function copyRepo(
  source: MoveSource,
  from: string,
  prefix: CommandPrefix,
  to: string,
  { look, ...copying }: Copying & { look: Pick<FolderLook, "files" | "bytes"> },
): Promise<{ left: string[]; mustBeAsCopied: () => Promise<void> }> {
  const before = await source.state(from);
  // Its `.git` file, where it came along, leads to the repo on the machine left.
  const script = `cd -- ${quote(to)} && if [ -f .git ]; then rm -f .git; fi`;
  await runThere(prefix, script, copying.signal && { signal: copying.signal });
  const part = { to, most: mostFor(look), accept: inGit, ...copying };
  const { left } = await copyPart(source, { kind: "repo", folder: from }, prefix, part);
  return { left, mustBeAsCopied: async () => mustBeSame(from, before, await source.state(from)) };
}

/**
 * Copies the space folder `from` to the new, empty folder `to` there, with its git repo, and checks that all of it is
 * there. Returns what was left behind of it, and a check that fails once the folder isn't as it was copied any more.
 */
export async function copyFolder(
  source: MoveSource,
  from: string,
  prefix: CommandPrefix,
  to: string,
  { look, ...copying }: Copying & { look: Pick<FolderLook, "files" | "bytes" | "shared"> },
): Promise<{ left: string[]; mustBeAsCopied: () => Promise<void> }> {
  const before = await source.state(from);
  const part = { to, most: mostFor(look), ...copying };
  const parts = [];
  // Each tar is checked by itself, so the two mustn't be able to make something together: the repo's is its `.git`
  // and nothing else, and the files' then has none of that.
  if (look.shared)
    parts.push(await copyPart(source, { kind: "repo", folder: from }, prefix, { ...part, accept: inGit }));
  const rest = { ...part, ...(look.shared && { accept: (path: string) => !inGit(path) }) };
  parts.push(await copyPart(source, { kind: "files", folder: from }, prefix, rest));
  const files = parts.reduce((sum, p) => sum + p.files, 0);
  const bytes = parts.reduce((sum, p) => sum + p.bytes, 0);
  const there = await runThere(prefix, `cd -- ${quote(to)} && ${COUNT}`, copying.signal && { signal: copying.signal });
  if (there.replace(/\s+/g, " ") !== `${files} ${bytes}`)
    throw new Error(
      `not all files arrived: ${files} files of ${bytes} bytes went, ${there.replace(/\s+/g, " files of ")} bytes are there`,
    );
  const mustBeAsCopied = async () => mustBeSame(from, before, await source.state(from));
  return { left: parts.flatMap((p) => p.left), mustBeAsCopied };
}
