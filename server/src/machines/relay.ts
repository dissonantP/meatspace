import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { IGNORED_IN_NAMES } from "@meatspace/shared";
import { extract, type Header, pack } from "tar-stream";

// What goes from one machine to another is a tar, which passes through here entry by entry. Nothing of it is taken on
// trust: only plain files, folders and links go on, each at a path of its own below where the tar is unpacked.

type Options = {
  /**
   * The files come from Meatspace's own machine: its links lead where the user made them, and git's settings stay.
   * Else links that lead out of the folder, and what has git run programs, are left behind.
   */
  trusted: boolean;
  /** Which paths may go, if not all. */
  accept?: (path: string) => boolean;
  links?: boolean;
  /** How much may go: what the other machine said it has, and some. */
  most: { bytes: number; entries: number };
};

type Link = { name: string; linkname: string; mode: number; mtime: Date; type: "symlink" };

export type Relayed = {
  files: number;
  bytes: number;
  /** The links and git settings left behind. */
  left: string[];
};

/** A HEAD names a ref or a commit; one is held in memory only if it's no longer than that takes. */
const MOST_HEAD = 1024;

/** A git config is read and written anew; no honest one is bigger. */
const MOST_CONFIG = 1024 * 1024;

/** A file that only names a commit or another ref: run as a script, it does nothing. */
const REF = /^(ref: refs\/(?!\S*\.\.)[\w./-]+|[0-9a-f]{40}|[0-9a-f]{64})\n$/;

/** The settings of a repo that only say what it is and where its remotes are; any other can name a program. */
const GIT_KEYS =
  /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol)|extensions\.(objectformat|worktreeconfig)|user\.(name|email)|remote\..+\.(url|pushurl|fetch|push)|branch\..+\.(remote|merge|rebase)|submodule\..+\.(url|active))$/i;

/** Names as a file system that folds case, or leaves some characters out, would take them. */
const folded = (path: string) => path.replace(IGNORED_IN_NAMES, "").normalize("NFC").toLowerCase();

/** Turns the tar `input` into one that can be unpacked into an empty folder. */
export function relayTar(input: Readable, options: Options): { output: Readable; done: Promise<Relayed> } {
  const to = pack();
  const output = new PassThrough();
  const done = relay(input, to, options);
  const piped = pipeline(to, output);
  const all = done.then(
    async (relayed) => {
      to.finalize();
      await piped;
      return relayed;
    },
    (e) => {
      to.destroy(e);
      output.destroy(e);
      input.destroy();
      throw e;
    },
  );
  piped.catch(() => undefined);
  return { output, done: all };
}

async function relay(input: Readable, to: ReturnType<typeof pack>, options: Options): Promise<Relayed> {
  const { trusted, accept, links: withLinks = true, most } = options;
  const from = extract();
  input.once("error", (e) => from.destroy(e));
  input.pipe(from);
  const relayed: Relayed = { files: 0, bytes: 0, left: [] };
  const sizes = new Map<string, number>();
  const seen = new Set<string>();
  const links: Link[] = [];
  /** Files called HEAD from a machine that isn't trusted, which go only once it's known their folder isn't a repo. */
  const heads: { header: Partial<Header> & { name: string }; content: Buffer }[] = [];
  let entries = 0;

  for await (const entry of from) {
    const { header } = entry;
    const path = pathOf(header.name);
    if (path === undefined) {
      entry.resume();
      continue;
    }
    if (accept && !accept(path)) throw new Error(`the other machine sent a file that wasn't asked for: ${path}`);
    if (seen.has(path)) throw new Error(`the other machine sent ${path} twice`);
    seen.add(path);
    if (++entries > most.entries) throw new Error("the other machine sent more files than it said it has");
    const { type } = header;
    const clean = {
      name: path,
      // Nobody else gets to write what another machine sent.
      mode: (header.mode ?? 0o600) & (trusted ? 0o777 : 0o755),
      mtime: header.mtime ?? new Date(),
    };
    const gits = trusted ? undefined : gitPart(path, type);
    const head = !trusted && isBareHead(path);
    const gitLink = !trusted && folded(path).split("/").includes(".git");
    if (type === "symlink") {
      entry.resume();
      if (!withLinks || gitLink) relayed.left.push(path);
      else links.push({ ...clean, type, linkname: header.linkname ?? "" });
    } else if (type === "directory") {
      entry.resume();
      to.entry({ ...clean, type }, () => undefined);
    } else if (type === "link") {
      // Another name of a file that went before.
      entry.resume();
      const linkname = pathOf(header.linkname ?? "");
      const size = linkname === undefined ? undefined : sizes.get(linkname);
      if (size === undefined || gitLink || head) relayed.left.push(path);
      else {
        to.entry({ ...clean, type, linkname: linkname as string }, () => undefined);
        sizes.set(path, size);
        relayed.files++;
        relayed.bytes += size;
      }
    } else if (type === "file" || type === "contiguous-file") {
      const size = header.size ?? 0;
      if (relayed.bytes + size > most.bytes) throw new Error("the other machine sent more than it said it has");
      if (head) {
        if (size > MOST_HEAD) {
          entry.resume();
          relayed.left.push(path);
          continue;
        }
        const content = await buffer(entry);
        heads.push({ header: { ...clean, type: "file", size }, content });
        relayed.bytes += size;
        continue;
      }
      let content: Buffer | undefined;
      let drop = false;
      if (gits) {
        if (size <= MOST_CONFIG) content = await buffer(entry);
        else entry.resume();
        // A branch can be called anything, `config` or `hooks` too, and its file holds nothing but a commit's name.
        if (content && folded(path).split("/").includes("refs") && REF.test(content.toString("latin1")))
          clean.mode &= 0o644;
        else {
          if (gits === "config") content = content && (await cleanConfig(content));
          else if (gits === "pointer") content = content && keptPointer(path, content);
          else content = undefined;
          drop = !content;
        }
      }
      if (drop) {
        relayed.left.push(path);
        continue;
      }
      const length = content?.length ?? size;
      if (content) await put(to, { ...clean, type: "file", size: length }, content);
      else await pipeline(entry, to.entry({ ...clean, type: "file", size }));
      sizes.set(path, length);
      relayed.files++;
      relayed.bytes += length;
    } else throw new Error(`${path} isn't a file, folder or link`);
  }

  // Last, so nothing is ever written through one.
  const through = new Set(links.map((l) => folded(l.name)));
  for (const path of seen) {
    const parts = folded(path).split("/");
    for (let i = 1; i < parts.length; i++)
      if (through.has(parts.slice(0, i).join("/")))
        throw new Error(`the other machine sent ${path}, which goes through a link`);
  }
  // A folder that's a repo without a `.git` brings settings and hooks that nothing above looks at: without its HEAD it's
  // none.
  // Everything that's there, and every folder on the way to it.
  const there = new Set<string>();
  for (const path of seen) {
    const parts = folded(path).split("/");
    for (let i = 1; i <= parts.length; i++) there.add(parts.slice(0, i).join("/"));
  }
  const isRepo = (head: string) => {
    const at = folded(head).slice(0, -"head".length);
    return there.has(`${at}commondir`) || (there.has(`${at}objects`) && there.has(`${at}refs`));
  };
  for (const { header, content } of heads) {
    if (isRepo(header.name)) {
      relayed.left.push(header.name);
      relayed.bytes -= content.length;
    } else {
      await put(to, header, content);
      relayed.files++;
    }
  }

  const targets = new Map(links.map((l) => [l.name, l.linkname]));
  const asFolded = new Set(links.map((l) => folded(l.name)));
  // Two names that are one to a file system that folds case: there, a link among them can't be told where it leads.
  const names = new Map<string, number>();
  for (const path of seen) names.set(folded(path), (names.get(folded(path)) ?? 0) + 1);
  for (const link of links) {
    const unsafe = (names.get(folded(link.name)) ?? 0) > 1 || !staysInside(link.name, targets, asFolded);
    if (!trusted && (unsafe || (isBareHead(link.name) && isRepo(link.name)))) {
      relayed.left.push(link.name);
      continue;
    }
    to.entry(link, () => undefined);
    relayed.files++;
  }
  return relayed;
}

const put = (to: ReturnType<typeof pack>, header: Partial<Header> & { name: string }, content: Buffer) =>
  new Promise<void>((done, fail) => to.entry(header, content, (e) => (e ? fail(e) : done())));

/** Whether git would take the file for the HEAD of a repo that has no `.git`. */
function isBareHead(path: string) {
  const parts = folded(path).split("/");
  return parts.at(-1) === "head" && !parts.includes(".git");
}

/** The entry's path below the folder; undefined for the folder itself. Fails for one that isn't below it. */
function pathOf(name: string): string | undefined {
  const parts = name.split("/").filter((part) => part !== "" && part !== ".");
  if (name.startsWith("/") || parts.includes("..") || name.includes("\0"))
    throw new Error(`the other machine sent a path that leaves the folder: ${name}`);
  // What isn't UTF-8 reads as this, and would arrive under another name.
  if (name.includes("\ufffd")) throw new Error(`a file name isn't valid UTF-8: ${name}`);
  return parts.length ? parts.join("/") : undefined;
}

/**
 * Whether the link leads to something in the folder, also by way of the other links. `asFolded` has their names as a file
 * system that folds case takes them: one that's a link only there, or only here, isn't followed.
 */
function staysInside(path: string, links: ReadonlyMap<string, string>, asFolded: ReadonlySet<string>): boolean {
  const at = path.split("/").slice(0, -1);
  const left = (links.get(path) ?? "").split("/");
  if (left[0] === "") return false;
  let hops = 0;
  while (left.length) {
    const part = left.shift() as string;
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!at.pop()) return false;
      continue;
    }
    at.push(part);
    const reached = at.join("/");
    const target = links.get(reached);
    if (target === undefined) {
      if (asFolded.has(folded(reached))) return false;
      continue;
    }
    if (target.startsWith("/") || ++hops > 40) return false;
    at.pop();
    left.unshift(...target.split("/"));
  }
  return true;
}

/**
 * What a file is to git, when it's from a machine that isn't trusted: its settings, a `.git` file, a hook, or what
 * points to other folders. Undefined for any other.
 */
function gitPart(path: string, type: Header["type"]): "config" | "pointer" | "drop" | undefined {
  const parts = folded(path).split("/");
  const at = parts.indexOf(".git");
  if (at < 0 || type === "directory") return undefined;
  const name = parts.at(-1) as string;
  if (at === parts.length - 1) return "pointer";
  if (name === "config" || name === "config.worktree") return "config";
  // Git runs what's right in a `hooks` folder.
  if (parts.at(-2) === "hooks") return "drop";
  return ["commondir", "gitdir", "alternates", "http-alternates"].includes(name) ? "drop" : undefined;
}

/** A `.git` file stays only if it leads to a git folder that comes along, as a submodule's does. */
function keptPointer(path: string, content: Buffer): Buffer | undefined {
  if (basename(path).toLowerCase() !== ".git") return undefined;
  const to = /^gitdir: ([^\n]+)\n?$/.exec(content.toString("utf8"))?.[1];
  if (!to || to.startsWith("/")) return undefined;
  const parts = dirname(path) === "." ? [] : dirname(path).split("/");
  for (const part of to.split("/")) {
    if (part === "..") {
      if (!parts.pop()) return undefined;
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.includes(".git") ? content : undefined;
}

/**
 * The config with only the settings that can't name a program; undefined if it can't be read. Git reads and writes it,
 * without following includes.
 */
async function cleanConfig(content: Buffer): Promise<Buffer | undefined> {
  const dir = await mkdtemp(join(tmpdir(), "meatspace-config-"));
  try {
    const [from, to] = [join(dir, "from"), join(dir, "to")];
    await writeFile(from, content);
    await writeFile(to, "");
    const listed = await gitConfig(["--file", from, "--null", "--list"]).catch(() => undefined);
    if (listed === undefined) return undefined;
    for (const item of listed.split("\0").filter(Boolean)) {
      const [key = "", ...value] = item.split("\n");
      if (GIT_KEYS.test(key)) await gitConfig(["--file", to, "--add", key, value.length ? value.join("\n") : "true"]);
    }
    return await buffer(createReadStream(to));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const gitConfig = (args: string[]) =>
  new Promise<string>((done, fail) => {
    const git = spawn("git", ["config", ...args], { cwd: tmpdir(), stdio: ["ignore", "pipe", "ignore"] });
    const said: Buffer[] = [];
    git.stdout.on("data", (chunk: Buffer) => said.push(chunk));
    git.once("error", fail);
    git.once("close", (code) =>
      code === 0 ? done(Buffer.concat(said).toString("utf8")) : fail(new Error("a git config there can't be read")),
    );
  });
