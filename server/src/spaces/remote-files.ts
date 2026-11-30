import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocName, type DocTree, type FileEntry, InnerFolder, isDocName } from "@meatspace/shared";
import { type CommandPrefix, quote, runOnHostBytes } from "../agents/host-exec";
import { FolderError } from "../agents/registry";
import { versionOf } from "../version";
import {
  checkFolderMove,
  checkVersionOf,
  DocExistsError,
  DocNotFoundError,
  type FileKind,
  type Lister,
  taken,
  treeOf,
} from "./docs";
import { foldersFirst, textOf } from "./files";
import type { SpaceFiles } from "./space-files";

/** How the scripts below say what went wrong, as their exit codes. */
const MISSING = 3;
const NOT_PLAIN = 4;
const TAKEN = 5;
const NO_FOLDER = 6;

/**
 * Starts every script: in the space's folder ($1), with `at` and `dir`, which set $f to a path in
 * it after walking the folders on the way, each a real folder and never a symlink (with `make`,
 * the missing ones are made), and `plain`, whether $f is a plain file.
 */
const PRELUDE = `cd -P -- "$1" 2>/dev/null || exit ${NO_FOLDER}
shift
at() {
  f=.; rest=$1
  while :; do
    case $rest in */*) part=\${rest%%/*}; rest=\${rest#*/} ;; *) break ;; esac
    f=$f/$part
    if [ -L "$f" ] || { [ -e "$f" ] && [ ! -d "$f" ]; }; then exit ${NOT_PLAIN}; fi
    if [ ! -d "$f" ]; then [ "$2" = make ] || exit ${MISSING}; mkdir -- "$f" || exit 1; fi
  done
  f=$f/$rest
}
dir() { if [ -z "$1" ]; then f=.; else at "$1/." "$2"; f=\${f%/.}; fi; }
plain() { [ -f "$f" ] && [ ! -L "$f" ]; }
`;

/**
 * Every entry under the folder, each `<d|f|o><path>` ended by a NUL, not looking inside hidden folders
 * or node_modules. A folder it may not read lists nothing, as here; any other error fails it (find speaks English, to tell them apart).
 */
const TREE = `{ errs=$(LC_ALL=C find . -mindepth 1 \\( -type d -exec printf 'd%s\\0' {} + -o -type f -exec printf 'f%s\\0' {} + \
-o -exec printf 'o%s\\0' {} + \\) \\( -name '.*' -o -name node_modules \\) -prune 2>&1 >&3); } 3>&1
if [ -n "$errs" ] && printf '%s\\n' "$errs" | grep -v 'Permission denied' >&2; then exit 1; fi`;

/** Writes $f from the base64 that follows on the script's lines, refusing a symlink or anything not a plain file. */
const WRITE = `if [ -L "$f" ] || { [ -e "$f" ] && ! plain; }; then exit ${NOT_PLAIN}; fi
base64 -d > "$f" <<'EOF'`;

/**
 * The space's folder `root` on the host `prefix` runs commands on. Each call is one script run there
 * with that host's `sh` and its usual tools (find, base64, tar), with no helper installed, so it's
 * slow but needs nothing set up. Paths are checked here, as on this machine, before they go into a
 * script as quoted words.
 */
export function remoteFiles(prefix: CommandPrefix, root: string): SpaceFiles {
  /**
   * Runs `body` after the prelude, with `args` as $1…, about `path` (for errors); what it printed, or
   * the error its exit code means, as on this machine (`errors` says it otherwise). A script that
   * fails another way is a plain error: the host ran it, so it isn't the host's failure (HostError).
   */
  async function run(body: string, args: string[], path: string, errors: Errors = {}): Promise<Buffer> {
    const script = `set -- ${[root, ...args].map(quote).join(" ")}\n${PRELUDE}${body}\n`;
    const { code, stdout, stderr } = await runOnHostBytes(prefix, script);
    if (code === 0) return stdout;
    const known = { ...defaultErrors(path), ...errors }[code ?? -1];
    if (known) throw known();
    if (code === NO_FOLDER) throw new FolderError(`${root} isn't a folder any more`);
    throw new Error(stderr.trim() || `${prefix[0] ?? "sh"} exited with ${code}`);
  }
  const text = async (...a: Parameters<typeof run>) => (await run(...a)).toString();

  const entries = async (): Promise<Lister> => listerOf((await text(TREE, [], "")).split("\0").slice(0, -1));
  const tree = async () => treeOf(await entries());
  /**
   * The folder's entries, once `name` is checked to be a docs folder: one the docs tree shows, as
   * docs.ts docFolder decides from the folder itself.
   */
  const docsFolder = async (name: string) => {
    const list = await entries();
    // The name exactly (not trimmed), since it then goes into a script as it is.
    if (!isDocName(name) || !treeOf(list).folders.includes(name))
      throw new DocNotFoundError(`${name} isn't a docs folder`);
    return list;
  };
  const doc = docFile;
  const readPlain = (path: string, name = path, errors?: Errors) =>
    run(
      `at "$1"; [ -e "$f" ] || [ -L "$f" ] || exit ${MISSING}; plain || exit ${NOT_PLAIN}; cat -- "$f"`,
      [path],
      name,
      errors,
    );
  const writePlain = (path: string, data: string, name = path) =>
    run(`at "$1" make\n${WRITE}\n${Buffer.from(data).toString("base64")}\nEOF`, [path], name);
  const docMissing = (name: string) => ({ [MISSING]: () => new DocNotFoundError(`there's no doc ${name}`) });
  const readDocText = (name: string) => readPlain(doc(name), name, docMissing(name)).then(String);
  /** Moves `from` (checked by `check`, a test on $f) to `to`, which mustn't be there, made with its folders. */
  const move = (from: string, to: string, check: string, name: string, toName: string) =>
    run(
      `at "$1"; ${check} || exit ${MISSING}; src=$f; at "$2" make
if [ -e "$f" ] || [ -L "$f" ]; then exit ${TAKEN}; fi
mv -- "$src" "$f"`,
      [from, to],
      name,
      { [TAKEN]: () => new DocExistsError(taken(toName)) },
    );

  return {
    remote: { prefix, root },
    docTree: tree,
    async readDoc(name) {
      const text = await readDocText(name);
      return { name, text, version: versionOf(text) };
    },
    async writeDoc(name, text, version) {
      if (version !== undefined) await checkVersionOf(name, () => readDocText(name), version);
      await writePlain(doc(name), text, name);
      return { name, text, version: versionOf(text) };
    },
    async makeDocFolder(name) {
      await run(`at "$1" make; mkdir -- "$f" 2>/dev/null || exit ${TAKEN}`, [DocName.parse(name)], name, {
        [TAKEN]: () => new DocExistsError(taken(name)),
      });
    },
    async moveDoc(from, to) {
      if (from === to) await readDocText(from);
      else await move(doc(from), doc(to), "plain", `doc ${from}`, to);
    },
    async moveDocFolder(from, to) {
      await docsFolder(from);
      if (from === to) return;
      checkFolderMove(from, to);
      await move(from, DocName.parse(to), '[ -d "$f" ] && [ ! -L "$f" ]', from, to);
    },
    async removeDoc(name) {
      await run(`at "$1"; plain || exit ${MISSING}; rm -- "$f"`, [doc(name)], name, docMissing(name));
    },
    async removeDocFolder(name) {
      await docsFolder(name);
      await run(`dir "$1"; rm -rf -- "$f"`, [name], name);
    },
    async docFolderContents(name) {
      const docs = treeOf(await docsFolder(name), name).docs.length;
      const dots = await text(`dir "$1"; find "$f" -mindepth 1 ! -type d -exec printf '.%.0s' {} +`, [name], name);
      return { docs, files: dots.length };
    },
    async listFiles(dir) {
      const out = await text(
        `dir "$1"; find "$f" -mindepth 1 -maxdepth 1 \\( -type d -exec printf 'd%s\\0' {} + -o -exec printf 'f%s\\0' {} + \\)`,
        [inner(dir)],
        dir,
      );
      return out
        .split("\0")
        .slice(0, -1)
        .map((line): FileEntry => ({ name: line.slice(line.lastIndexOf("/") + 1), folder: line[0] === "d" }))
        .sort(foldersFirst);
    },
    async fileResponse(path, method, headers) {
      const bytes = await readPlain(inner(path));
      const all = { ...headers, "content-length": String(bytes.length), "x-content-type-options": "nosniff" };
      return new Response(method === "HEAD" ? null : new Uint8Array(bytes), { headers: all });
    },
    readText: async (path) => textOf(await readPlain(inner(path)), path),
    async writeText(path, data) {
      await writePlain(inner(path), data);
    },
    async kind(path) {
      // A folder on the way that isn't there means there's nothing at the path.
      const out = await text(
        `(at "$1"
if [ -L "$f" ]; then echo other; elif [ -d "$f" ]; then echo folder; elif [ -f "$f" ]; then echo file
elif [ -e "$f" ]; then echo other; fi); c=$?; [ "$c" -eq ${MISSING} ] || exit "$c"`,
        [inner(path)],
        path,
      );
      return (out.trim() || undefined) as FileKind | undefined;
    },
    async makeFolder(path) {
      await run(`at "$1" make; mkdir -- "$f" 2>/dev/null || exit ${TAKEN}`, [inner(path)], path, {
        [TAKEN]: () => new DocExistsError(`${path} already exists`),
      });
    },
    async readDocs(names) {
      if (!names.length) return [];
      const out = await text(READ_DOCS, names.map(docFile), "");
      return out
        .split("\n")
        .slice(0, names.length)
        .map((line) => Buffer.from(line, "base64").toString());
    },
    async onThisMachine(path) {
      const archive = await run(`dir "$1"; tar -cf - -C "$f" .`, [inner(path)], path);
      const copy = mkdtempSync(join(tmpdir(), "meatspace-remote-"));
      const done = () => rmSync(copy, { recursive: true, force: true });
      await untar(archive, copy).catch((e) => {
        done();
        throw e;
      });
      return { path: copy, done };
    },
  };
}

type Errors = Partial<Record<number, () => Error>>;

/** What the scripts' exit codes mean about `path`, as the same failure on this machine would say it. */
const defaultErrors = (path: string): Errors => ({
  [MISSING]: () => new DocNotFoundError(`there's no ${path}`),
  [NOT_PLAIN]: () => new FolderError(`${path} isn't a plain file, or leads through something that isn't a folder`),
  [TAKEN]: () => new DocExistsError(`${path} is already there`),
});

/** `path` checked as a path in the space's folder ("" for the folder itself). */
function inner(path: string) {
  if (path !== "" && !InnerFolder.safeParse(path).success) throw new FolderError(`${path} isn't in the space's folder`);
  return path;
}

/** Unpacks the tar `archive` into the folder `into`. */
function untar(archive: Buffer, into: string) {
  return new Promise<void>((resolve, reject) => {
    const tar = spawn("tar", ["-xf", "-", "-C", into], { stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    tar.stderr.on("data", (b: Buffer) => {
      err += b;
    });
    tar.on("error", reject);
    tar.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`tar: ${err.trim() || code}`))));
    tar.stdin.end(archive);
  });
}

const docFile = (name: string) => `${DocName.parse(name)}.md`;

/** Each doc's text named by $1…, as one line of base64; one that's gone since it was listed is empty. */
const READ_DOCS = `for name; do (at "$name"; if plain; then base64 < "$f" | tr -d '\\n'; fi); echo; done`;

/** A folder's entries as TREE lists them, by the folder they're in. */
function listerOf(lines: string[]): Lister {
  const children = new Map<string, { name: string; kind: FileKind }[]>();
  for (const line of lines) {
    const path = line.slice(3);
    const at = path.lastIndexOf("/");
    const folder = at < 0 ? "" : path.slice(0, at);
    const kind = ({ d: "folder", f: "file" } as const)[line[0] as "d" | "f"] ?? "other";
    children.set(folder, [...(children.get(folder) ?? []), { name: path.slice(at + 1), kind }]);
  }
  return (folder) => children.get(folder) ?? [];
}

/** Each of `scripts` (with its own $1…) run in its own shell, all in one run on the host, each ended by its exit code. */
async function runEach(
  prefix: CommandPrefix,
  scripts: { root: string; args?: string[]; body: string }[],
  [before, after]: [string, string],
) {
  const all = scripts
    .map(
      ({ root, args = [], body }) =>
        `(set -- ${[root, ...args].map(quote).join(" ")}\n${PRELUDE}${body}\n)\nprintf '${before}%s${after}' "$?"`,
    )
    .join("\n");
  const { code, stdout, stderr } = await runOnHostBytes(prefix, `${all}\n`);
  if (code !== 0) throw new Error(stderr.trim() || `${prefix[0] ?? "sh"} exited with ${code}`);
  return stdout.toString();
}

const failed = (root: string, code: number) =>
  code === NO_FOLDER
    ? new FolderError(`${root} isn't a folder any more`)
    : new Error(`reading ${root} failed (${code})`);

/**
 * The docs trees of many folders on one host, in one run there (for the docs index across spaces,
 * which would otherwise run once per space): each its tree, or why it couldn't be read.
 */
export async function docTreesOn(prefix: CommandPrefix, roots: string[]): Promise<(DocTree | Error)[]> {
  if (!roots.length) return [];
  // Entries are never empty, so an empty one ends a folder's, and its exit code follows.
  const parts = (
    await runEach(
      prefix,
      roots.map((root) => ({ root, body: TREE })),
      ["\\0", "\\0"],
    )
  ).split("\0");
  let i = 0;
  return roots.map((root) => {
    const lines: string[] = [];
    while (i < parts.length && parts[i] !== "") lines.push(parts[i++] as string);
    const code = Number(parts[i + 1]);
    i += 2;
    return code === 0 ? treeOf(listerOf(lines)) : failed(root, code);
  });
}

/** The texts of each folder's docs `names`, many folders on one host in one run there, as readDocs gives them. */
export async function readDocsOn(
  prefix: CommandPrefix,
  folders: { root: string; names: string[] }[],
): Promise<(string[] | Error)[]> {
  const wanted = folders.filter((f) => f.names.length);
  // Base64 lines never start with #, which marks a folder's exit code.
  const lines = wanted.length
    ? (
        await runEach(
          prefix,
          wanted.map(({ root, names }) => ({ root, args: names.map(docFile), body: READ_DOCS })),
          ["#", "\\n"],
        )
      ).split("\n")
    : [];
  let i = 0;
  const read = new Map(
    wanted.map((f) => {
      const texts: string[] = [];
      while (i < lines.length && !lines[i]?.startsWith("#")) texts.push(lines[i++] as string);
      const code = Number(lines[i++]?.slice(1));
      return [f, code === 0 ? texts.map((t) => Buffer.from(t, "base64").toString()) : failed(f.root, code)];
    }),
  );
  return folders.map((f) => read.get(f) ?? []);
}
