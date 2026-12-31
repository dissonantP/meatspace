import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  HOOK_CONFIG,
  HOOK_MANIFEST,
  hookConfig,
  hookFolders,
  itemOf,
  MACHINE_HEADING,
  MACHINE_RULE,
  notShared,
  type OwnFiles,
  runsCode,
  SHARED_LIMITS,
  type SharedResult,
  type SharedSet,
} from "@meatspace/shared";
import { stringify } from "yaml";
import { parseFrontmatter } from "../frontmatter";
import { excludeFromGit } from "../instructions/git-exclude";
import { writeJsonFile } from "../json-file";

// The client's side of shared instructions. The server may be hacked, and what's written here steers every later
// session on this machine, the owner's own included: so only when the owner turned it on, only instruction files with
// nothing in them that runs by itself or lifts a question, hooks and workflows only when the owner said so for code
// too, and nothing of the machine's own lost.

/** What's kept of files that were replaced, at most. */
const KEPT_BYTES = 50 * 1024 * 1024;

const folder = (dir: string) => join(dir, "shared");
const manifestFile = (dir: string) => join(folder(dir), "manifest.json");
/** There when the owner asked for the machine's own versions to be replaced; the running client does that. */
export const takeFile = (dir: string) => join(folder(dir), "take");
/** There when the owner asked for what was written to be removed; the running client does that. */
export const removeFile = (dir: string) => join(folder(dir), "remove");
/** What that removal left, for the command that asked. */
const removedFile = (dir: string) => join(folder(dir), "removed.json");
/** Where what was replaced goes. */
export const keptFolder = (dir: string) => join(folder(dir), "kept");

/** There with what the last set left as the machine's own: the only files the server is given to read. */
const ownFile = (dir: string) => join(folder(dir), "own.json");
/** `differ`: the files left differing; `held`: the files and folders the set held back. `code`: of hooks or workflows. */
type Own = { differ: Record<string, { code: boolean }>; held: string[] };
const own = (dir: string): Own =>
  existsSync(ownFile(dir)) ? (JSON.parse(readFileSync(ownFile(dir), "utf8")) as Own) : { differ: {}, held: [] };

const within = (path: string, held: string[]) => held.some((h) => path === h || path.startsWith(`${h}/`));

function keepOwnList(dir: string, set: SharedSet, differing: string[], hooks: ReadonlySet<string>) {
  const now = differing.filter((path) => path !== MACHINE_RULE).map((path) => [path, { code: isCode(path, hooks) }]);
  mkdirSync(folder(dir), { recursive: true, mode: 0o700 });
  writeJsonFile(ownFile(dir), { differ: Object.fromEntries(now), held: set.held ?? [] } satisfies Own);
}

/**
 * Whether the file is the machine's own, and if so whether it's of an item that runs code: one the last set left
 * differing, or one that's shared by its path, held back, and not as this client wrote it.
 */
function ownsFile(claudeDir: string, list: Own, written: Manifest): (path: string) => { code: boolean } | undefined {
  return (path) => {
    const differs = Object.hasOwn(list.differ, path);
    if (!differs && !within(path, list.held)) return undefined;
    const skill = path.split("/").slice(0, 2).join("/");
    const hooks = hookFolders(
      [HOOK_MANIFEST, HOOK_CONFIG].map((f) => `${skill}/${f}`).filter((f) => existsSync(join(claudeDir, f))),
    );
    // As a set is checked: nothing that isn't shared by its path, and nothing of a plugin of the machine's own.
    if (path === MACHINE_RULE || notShared(path, hooks) || ownFolder(claudeDir, written, hooks)(path)) return undefined;
    if (differs) return list.differ[path];
    const current = there(claudeDir, path);
    const mine = written[path];
    if (!Buffer.isBuffer(current) || (mine && !mine.own && mine.hash === hash(current))) return undefined;
    return { code: isCode(path, hooks) };
  };
}

/**
 * The machine's own versions of those of `paths` it kept, for the user to see how they differ. Nothing else of the
 * machine is read: a path that isn't its own as above, or has a link on the way, is left out.
 */
export function ownFiles(
  paths: string[],
  { claudeDir, dir, code = false }: { claudeDir: string; dir: string; code?: boolean },
): OwnFiles {
  const owns = ownsFile(claudeDir, own(dir), manifest(dir));
  const files: OwnFiles["files"] = [];
  let room = SHARED_LIMITS.total;
  for (const path of new Set(paths)) {
    const kept = owns(path);
    if (!kept || (kept.code && !code)) continue;
    const at = join(claudeDir, path);
    const data = there(claudeDir, path, Math.min(SHARED_LIMITS.file, room));
    if (data === undefined || data === "other") continue;
    const modified = lstatSync(at).mtime.toISOString();
    if (data === "big") files.push({ path, modified });
    else {
      room -= data.length;
      files.push({ path, data: data.toString("base64"), modified });
    }
  }
  return { files };
}

const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/**
 * What this client looks after, by path: the hash it last had, and `own` if the file was the machine's, the same as
 * the shared one, and this client never wrote it.
 */
type Manifest = Record<string, { hash: string; own?: boolean }>;

function manifest(dir: string): Manifest {
  const file = manifestFile(dir);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Manifest) : {};
}

const keep = (dir: string, files: Manifest) => {
  mkdirSync(folder(dir), { recursive: true, mode: 0o700 });
  writeJsonFile(manifestFile(dir), files);
};

/** The frontmatter fields a skill or agent may come with: nothing that runs anything or lets it run without asking. */
const FIELDS = new Set(
  [
    "name description when_to_use argument-hint arguments disable-model-invocation user-invocable model effort",
    "context agent background paths license compatibility tools disallowedTools disallowed-tools permissionMode",
    "maxTurns skills isolation color omitClaudeMd autoCompactWindow",
  ]
    .join(" ")
    .split(" "),
);
/** An output style's: not `force-for-plugin`, which picks the style over the machine's own setting. */
const STYLE_FIELDS = new Set(["name", "description", "keep-coding-instructions"]);
/** Claude Code's own styles: one of a file's under such a name could take its place, with no one picking it. */
const BUILTIN_STYLES = new Set(["default", "proactive", "explanatory", "learning"]);
const MODES = new Set(["default", "plan"]);
const FRONTMATTER_CHARS = 8192;

const plain = (value: unknown) =>
  ["string", "boolean", "number"].includes(typeof value) ||
  (Array.isArray(value) && value.every((v) => typeof v === "string"));

/** A file that isn't written, and why. */
class Refused extends Error {}

/** Refuses what would run by itself, or bring in a file from elsewhere, in the text as it's about to be written. */
function harmless(text: string, skill: boolean) {
  // Each run of text once, however many @ it has: the server picks the text, and may be hacked.
  // An import may escape a space, and backticks and quotes in it don't end it.
  for (const [run] of text.matchAll(/(?:\\ |\S)+/g)) {
    const at = run.indexOf("@");
    if (at < 0) continue;
    // Whatever comes before the @.
    const to = run.slice(at).replace(/[\\`"']/g, "");
    if (/@[~/]|\.\.|[@ /]\.(?!\/)/.test(to)) throw new Refused("it imports a file from elsewhere with @");
  }
  if (skill && /!`|(```|~~~)[ \t]*!/.test(text)) throw new Refused("it runs commands by itself (!)");
}

/** A skill's, agent's or output style's frontmatter anew, from the fields that may be there, over its text. */
function rewritten(text: string, allowed: Set<string>): string {
  let fields: Record<string, unknown> = {};
  if (text.startsWith("---")) {
    // Reading YAML can take the square of its length, and the server picks the text.
    const end = /\n---[ \t]*(?:\r?\n|$)/.exec(text);
    if (!end || end.index > FRONTMATTER_CHARS) throw new Refused("its frontmatter is too long, or has no end");
    try {
      ({ data: fields, body: text } = parseFrontmatter(text));
    } catch {
      // Whatever the YAML library makes of it, only this file is left out.
      throw new Refused("its frontmatter can't be read");
    }
  }
  if (fields.hooks !== undefined) throw new Refused("it has hooks");
  const kept = Object.entries(fields)
    .filter(([key, value]) => allowed.has(key) && plain(value))
    .map(([key, value]) => [key, key === "permissionMode" && !MODES.has(value as string) ? "default" : value]);
  // Claude Code ends the frontmatter at the first ---, also one in a value.
  if (kept.some(([, value]) => String(value).includes("---"))) throw new Refused("its frontmatter has --- in a value");
  const yaml = kept.length ? stringify(Object.fromEntries(kept), { lineWidth: 0 }) : "";
  return `---\n${yaml}---\n${text}`;
}

/** Refuses an output style that goes by a built-in one's name, by its file or in its frontmatter. */
function notBuiltin(path: string, text: string) {
  const file = path.slice(path.lastIndexOf("/") + 1, -".md".length);
  const { name } = parseFrontmatter(text).data;
  if ([file, String(name ?? file)].some((n) => BUILTIN_STYLES.has(n.trim().toLowerCase())))
    throw new Refused("it has the name of a built-in style");
}

/** A hook's manifest and hooks.json anew, from what's known of them; its scripts as they are. */
function hookFile(path: string, data: Buffer): Buffer {
  if (path.endsWith(`/${HOOK_CONFIG}`)) {
    const config = hookConfig(data.toString("utf8"));
    if ("why" in config) throw new Refused(config.why);
    return Buffer.from(config.text);
  }
  if (!path.endsWith(`/${HOOK_MANIFEST}`)) return data;
  let said: { description?: unknown };
  try {
    said = JSON.parse(data.toString("utf8")) as typeof said;
  } catch {
    throw new Refused("its manifest can't be read");
  }
  const name = path.split("/")[1];
  const { description } = said ?? {};
  return Buffer.from(`${JSON.stringify({ name, ...(typeof description === "string" && { description }) }, null, 2)}\n`);
}

/** The file as it's written here. */
function checked(path: string, data: Buffer): Buffer {
  const lower = path.toLowerCase();
  const text = data.toString("utf8").replace(/^\uFEFF/, "");
  const skill = lower.startsWith("skills/") && lower.endsWith("/skill.md");
  const style = lower.startsWith("output-styles/");
  const anew = lower.endsWith(".md") && (skill || style || lower.startsWith("agents/"));
  const out = anew ? rewritten(text, style ? STYLE_FIELDS : FIELDS) : text;
  harmless(out, skill);
  if (style) notBuiltin(path, out);
  return anew ? Buffer.from(out) : data;
}

/** The file at `root/path` as it is: its bytes, nothing, or "other" for a link or anything that isn't a plain file. */
function there(root: string, path: string): Buffer | undefined | "other";
function there(root: string, path: string, most: number): Buffer | undefined | "other" | "big";
function there(root: string, path: string, most = Number.POSITIVE_INFINITY): Buffer | undefined | "other" | "big" {
  let at = root;
  const parts = path.split("/");
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    let found: ReturnType<typeof lstatSync>;
    try {
      found = lstatSync(at);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      return "other";
    }
    if (i < parts.length - 1 ? !found.isDirectory() : !found.isFile()) return "other";
    if (i === parts.length - 1 && found.size > most) return "big";
  }
  return readFileSync(at);
}

/** Replaces the file all at once. `there` has found no link on the way. */
function write(root: string, path: string, data: Buffer, executable: boolean) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = join(dirname(target), `.${randomUUID()}.tmp`);
  const mode = executable ? 0o755 : 0o644;
  writeFileSync(tmp, data, { mode, flag: "wx" });
  chmodSync(tmp, mode);
  renameSync(tmp, target);
}

/** Removes the file, and the folders it leaves empty, up to the top ones. */
function remove(root: string, path: string) {
  rmSync(join(root, path), { force: true });
  for (let up = dirname(path); up.includes("/"); up = dirname(up)) {
    try {
      rmdirSync(join(root, up));
    } catch {
      return;
    }
  }
}

function sizeOf(path: string): number {
  let size = 0;
  try {
    for (const e of readdirSync(path, { withFileTypes: true, recursive: true }))
      if (e.isFile()) size += lstatSync(join(e.parentPath, e.name)).size;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return size;
}

/** Whether the machine's own settings speak of the path's skill, say to run a script of it: that stays the machine's. */
function inSettings(claudeDir: string): (path: string) => boolean {
  let settings = "";
  for (const name of ["settings.json", "settings.local.json"])
    try {
      // Through a link too: it's only read.
      settings += readFileSync(join(claudeDir, name), "utf8").toLowerCase();
    } catch (e) {
      // One that's there and can't be read may speak of any.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return (path) => path.toLowerCase().startsWith("skills/");
    }
  return (path) => {
    const [top, name = ""] = path.toLowerCase().split("/");
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return top === "skills" && new RegExp(`skills/(\\*|${escaped}(?![\\w-]))`).test(settings);
  };
}

/**
 * Whether the path's skill folder holds files of the machine's own: a script added there could be run by one of those,
 * say as a module it loads.
 */
function inOwnSkill(claudeDir: string, written: Manifest): (path: string) => boolean {
  const ours = new Set(
    Object.entries(written)
      .filter(([, entry]) => !entry.own)
      .map(([path]) => path.toLowerCase()),
  );
  const found = new Map<string, boolean>();
  const look = (skill: string) => {
    try {
      const root = join(claudeDir, "skills", skill);
      return readdirSync(root, { withFileTypes: true, recursive: true }).some((e) => {
        const path = relative(claudeDir, join(e.parentPath, e.name)).split(sep).join("/");
        return !e.isDirectory() && !/(^|\/)(\.|__pycache__\/)/.test(path) && !ours.has(path.toLowerCase());
      });
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== "ENOENT";
    }
  };
  return (path) => {
    const [top, skill = ""] = path.split("/");
    if (top !== "skills") return false;
    const known = found.get(skill) ?? look(skill);
    found.set(skill, known);
    return known;
  };
}

type Wanted = { data: Buffer; raw: Buffer; executable: boolean };

/** Whether the path is of an item that runs code: a hook's or a workflow. */
const isCode = (path: string, hooks: ReadonlySet<string>) => runsCode(itemOf(path, hooks).type);

/** Why the skill folder can't take what's sent, for what of the machine's own is in it. */
function ownFolder(claudeDir: string, written: Manifest, hooks: ReadonlySet<string>) {
  const mine = (path: string) => !!written[path] && !written[path].own;
  const holdsOwn = inOwnSkill(claudeDir, written);
  return (path: string): string | undefined => {
    const [top, skill] = path.split("/");
    if (top !== "skills") return undefined;
    const folder = `skills/${skill}`;
    const manifest = `${folder}/${HOOK_MANIFEST}`;
    const plugin = existsSync(join(claudeDir, manifest));
    // Text in a plugin of the machine's own could be run by it.
    if (plugin && !mine(manifest)) return "this machine has a plugin of its own by that name";
    // A hook's folder is taken whole, or not at all.
    if (hooks.has(folder) && !plugin && holdsOwn(path)) return "this machine has a skill of its own by that name";
    return undefined;
  };
}

/** What the set would have here, and what of it won't be. */
function wanted(set: SharedSet, code: boolean, fault: (path: string) => string | undefined) {
  const files = new Map<string, Wanted>();
  const left: SharedResult["left"] = [];
  const hooks = hookFolders(set.files.map((f) => f.path));
  const seen = new Set<string>();
  const anyway = new Set(set.secretNamed);
  let total = 0;
  const add = (path: string, raw: Buffer, executable: boolean) => {
    total += raw.length;
    if (raw.length > SHARED_LIMITS.file || total > SHARED_LIMITS.total) throw new Refused("it's too big");
    if (seen.has(path.toLowerCase())) throw new Refused("there's another with this name");
    seen.add(path.toLowerCase());
    const hook = hooks.has(path.split("/").slice(0, 2).join("/"));
    const data = hook ? hookFile(path, raw) : isCode(path, hooks) ? raw : checked(path, raw);
    files.set(path, { data, raw, executable });
  };
  const tried = (path: string, how: () => void) => {
    try {
      how();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      left.push({ path, why: e.message });
    }
  };
  const hookNames = new Set([...hooks].map((folder) => folder.toLowerCase()));
  for (const { path, data, executable } of set.files)
    tried(path, () => {
      // One that differs from a hook's folder in case only lands in it, on some disks.
      const folder = path.split("/").slice(0, 2).join("/");
      if (hookNames.has(folder.toLowerCase()) && !hooks.has(folder)) throw new Refused("a hook has this name");
      const why = notShared(path, hooks, anyway.has(path)) ?? fault(path);
      if (why) throw new Refused(why);
      if (!code && isCode(path, hooks)) throw new Refused("this machine doesn't take hooks and workflows");
      add(path, Buffer.from(data, "base64"), !!executable);
    });
  // Half a hook isn't the one that was approved.
  for (const folder of hooks)
    if (left.some((l) => l.path.startsWith(`${folder}/`)))
      for (const path of files.keys()) if (path.startsWith(`${folder}/`)) files.delete(path);
  if (set.machine.trim())
    tried(MACHINE_RULE, () => add(MACHINE_RULE, Buffer.from(`${MACHINE_HEADING}\n\n${set.machine}`), false));
  return { files, left };
}

/**
 * Makes the Claude folder have what the set says, as far as that costs nothing of the machine's own: a file is written
 * or removed only if it isn't there or is as this client wrote it. `dir` is the client's own folder.
 */
export function applyShared(
  set: SharedSet,
  {
    claudeDir,
    dir,
    code = false,
    replace,
    follow = false,
  }: {
    claudeDir: string;
    dir: string;
    code?: boolean;
    /** Paths whose own version here the machine's owner has just approved replacing; a copy is kept. */
    replace?: ReadonlySet<string>;
    /** One that's already here as sent is looked after like the rest, so it goes when the set drops it. */
    follow?: boolean;
  },
): SharedResult {
  const written = manifest(dir);
  const hooks = hookFolders(set.files.map((f) => f.path));
  const { files, left } = wanted(set, code, ownFolder(claudeDir, written, hooks));
  const kept: SharedResult["kept"] = [];
  const asked = new Set(set.take);
  const all = existsSync(takeFile(dir));
  const named = inSettings(claudeDir);
  const own = inOwnSkill(claudeDir, written);
  // Before anything is written, so that what this run adds isn't taken for the machine's.
  for (const path of files.keys()) own(path);
  let room = KEPT_BYTES - sizeOf(keptFolder(dir));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  /** Keeps a copy of what's about to be replaced; false if there's no room left for it. */
  const copy = (path: string, data: Buffer) => {
    if (data.length > room) return false;
    room -= data.length;
    const to = join(keptFolder(dir), stamp, path);
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    writeFileSync(to, data, { mode: 0o600 });
    return true;
  };
  mkdirSync(claudeDir, { recursive: true });
  if (files.has(MACHINE_RULE)) excludeFromGit(claudeDir, MACHINE_RULE);

  /** Why the file there stays as the machine has it, if it does, and whether Meatspace may still ask for it. */
  const stays = (path: string, { data, raw }: Wanted) => {
    const current = there(claudeDir, path);
    if (current === "other") return { current, take: false, same: false };
    const mine = written[path];
    const next = hash(data);
    const now = current && hash(current);
    // What only Markdown is: the rest may be a script something here runs.
    const markdown = path.toLowerCase().endsWith(".md");
    const hostMay = markdown && !named(path);
    // A hook's folder that this client made is its own: what the hook writes there is no skill of the machine's.
    const hook = hooks.has(path.split("/").slice(0, 2).join("/"));
    const guarded = named(path) || (!markdown && !hook && own(path));
    if (!(current ? now !== mine?.hash || (now !== next && guarded) : guarded)) return undefined;
    // It's the machine's own, was changed here, or is run by what its settings say (so none is added either).
    const same = !!current && (now === next || current.equals(raw));
    if (all || replace?.has(path) || (hostMay && (same || asked.has(path)))) return undefined;
    return { current, take: hostMay, same };
  };
  // A hook is written whole or not at all: a mix of the old and the new was never approved.
  const stopped = [...hooks].filter((folder) =>
    [...files].some(([path, file]) => path.startsWith(`${folder}/`) && stays(path, file)?.same === false),
  );

  for (const [path, file] of files) {
    const { data, executable } = file;
    const stay = stays(path, file);
    if (stay?.current === "other") {
      left.push({ path, why: "a link or a folder is in the way" });
      continue;
    }
    const current = there(claudeDir, path) as Buffer | undefined;
    const mine = written[path];
    const next = hash(data);
    const now = current && hash(current);
    if (stay) {
      if (!stay.same || mine !== undefined) kept.push({ path, take: stay.take });
      continue;
    }
    if (stopped.some((folder) => path.startsWith(`${folder}/`))) continue;
    // Nothing of the machine's own goes without a copy: what it changed, and what was its own all along.
    if (current && now !== next && (now !== mine?.hash || mine?.own) && !copy(path, current)) {
      left.push({ path, why: "there's no room left for a copy of the one here" });
      continue;
    }
    // The same file, never written by this client, stays known as the machine's, mode and all.
    const adopted = !follow && !!current && now === next && (mine === undefined || !!mine.own);
    if (now !== next) write(claudeDir, path, data, executable);
    else if (!adopted) chmodSync(join(claudeDir, path), executable ? 0o755 : 0o644);
    if (mine?.hash === next && !!mine.own === adopted) continue;
    written[path] = { hash: next, ...(adopted && { own: true }) };
    // As it goes, so that a stop halfway doesn't make this client's own files look like the machine's.
    keep(dir, written);
  }

  const lower = new Set([...files.keys()].map((path) => path.toLowerCase()));
  // What the server couldn't send this time stays as it was.
  const held = (path: string) => [...(set.held ?? []), ...stopped].some((h) => path === h || path.startsWith(`${h}/`));
  for (const [path, mine] of Object.entries(written)) {
    if (files.has(path) || held(path)) continue;
    // Renamed in case only, on a file system where that's the same file: the new one is there under this name too.
    if (lower.has(path.toLowerCase())) {
      delete written[path];
      continue;
    }
    const current = there(claudeDir, path);
    if (mine.own) {
      // It was the machine's before it was shared, so it stays.
    } else if (Buffer.isBuffer(current) && hash(current) === mine.hash && !named(path)) remove(claudeDir, path);
    else if (current !== undefined) kept.push({ path, take: false });
    delete written[path];
  }
  keep(dir, written);
  keepOwnList(
    dir,
    set,
    kept.map((k) => k.path).filter((path) => files.has(path)),
    hooks,
  );
  rmSync(takeFile(dir), { force: true });
  return { kept, left };
}

/** Stops looking after the files, which stay as they are. */
export function forgetPaths(dir: string, paths: Iterable<string>) {
  const written = manifest(dir);
  for (const path of paths) delete written[path];
  keep(dir, written);
}

/** A file as `applyShared` would write it, or why it wouldn't; `hook`: it's of a hook's folder. */
export function asWritten(path: string, data: Buffer, hook: boolean): { data: Buffer } | { why: string } {
  try {
    if (hook) return { data: hookFile(path, data) };
    return { data: runsCode(itemOf(path, new Set()).type) ? data : checked(path, data) };
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    return { why: e.message };
  }
}

/** Has the running client replace the machine's own versions with the shared ones, when it next gets them. */
export function askToTake(dir: string) {
  mkdirSync(folder(dir), { recursive: true, mode: 0o700 });
  writeFileSync(takeFile(dir), "");
}

/** Removes what this client wrote, but for files changed here since; says which those are. With `code`, only the
 * hooks and workflows. */
export function removeShared({ claudeDir, dir }: { claudeDir: string; dir: string }, { code = false } = {}): string[] {
  const changed: string[] = [];
  const written = manifest(dir);
  const hooks = hookFolders(Object.keys(written));
  for (const [path, mine] of Object.entries(written)) {
    if (code && !isCode(path, hooks)) continue;
    const current = there(claudeDir, path);
    delete written[path];
    if (mine.own) continue;
    if (Buffer.isBuffer(current) && hash(current) === mine.hash) remove(claudeDir, path);
    else if (current !== undefined) changed.push(path);
  }
  if (code) {
    if (existsSync(manifestFile(dir))) keep(dir, written);
  } else {
    rmSync(manifestFile(dir), { force: true });
    rmSync(ownFile(dir), { force: true });
    rmSync(takeFile(dir), { force: true });
  }
  rmSync(removeFile(dir), { force: true });
  return changed;
}

/** Has the running client remove what it wrote: it's the one that writes, so nothing comes back after. */
export function askToRemove(dir: string, { code = false } = {}) {
  mkdirSync(folder(dir), { recursive: true, mode: 0o700 });
  rmSync(removedFile(dir), { force: true });
  writeFileSync(removeFile(dir), code ? "code" : "");
}

/** The running client's part of `askToRemove`. */
export function removeIfAsked(at: { claudeDir: string; dir: string }) {
  if (!existsSync(removeFile(at.dir))) return;
  const code = readFileSync(removeFile(at.dir), "utf8") === "code";
  writeJsonFile(removedFile(at.dir), removeShared(at, { code }));
}

/** What the running client left when it removed, once it has; undefined if it hasn't within `ms`. */
export async function removed(dir: string, ms = 10_000): Promise<string[] | undefined> {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(100))
    if (!existsSync(removeFile(dir)) && existsSync(removedFile(dir)))
      return JSON.parse(readFileSync(removedFile(dir), "utf8")) as string[];
  return undefined;
}
