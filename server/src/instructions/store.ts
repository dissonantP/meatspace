import { randomUUID } from "node:crypto";
import {
  chmodSync,
  type Dirent,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  ABSENT_VERSION,
  type CreateOutputStyleRequest,
  type DescribedFile,
  HOOK_MANIFEST,
  type InstructionFile,
  OutputStyleId,
  type OutputStyleList,
  type OutputStyleSummary,
  type SaveDescribedFileRequest,
  SECRET_NAME,
  SkillName,
  type SkillSummary,
} from "@meatspace/shared";
import { Document } from "yaml";
import { FrontmatterError, parseFrontmatter } from "../frontmatter";
import { versionOf } from "../version";
import { isHookFolder } from "./shared-set";

/** A path that isn't allowed: a bad segment (`..`, hidden, a secret) or, once resolved, outside its root. */
export class BadPathError extends Error {}
export class NotFoundError extends Error {}
export class ExistsError extends Error {}
/** The version sent isn't the file's current one: it changed on disk since it was loaded. */
export class StaleFileError extends Error {}

const CLAUDE_MD = "CLAUDE.md";
const SKILL_MD = "SKILL.md";
const SETTINGS = "settings.json";

/** Claude Code's own output styles, with its own descriptions. Default is the one used when the settings name none. */
const DEFAULT_STYLE = "Default";
const BUILTIN_STYLES: OutputStyleSummary[] = [
  [DEFAULT_STYLE, "Claude completes coding tasks efficiently and provides concise responses"],
  ["Explanatory", "Claude explains its implementation choices and codebase patterns"],
  ["Learning", "Claude pauses and asks you to write small pieces of code for hands-on practice"],
].map(([name = "", description = ""]) => ({ id: name.toLowerCase(), name, description, builtin: true }));
/** Style names match whatever their case, as Claude Code's settings may write them. */
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A file whose frontmatter doesn't parse, so it can't be read as its fields. */
export class BadFileError extends Error {}
/** The settings file wasn't JSON, so it can't be edited safely. */
export class BadSettingsError extends Error {}

/** A name that may be used: not empty, `.` or `..`, hidden, or holding a slash or NUL. */
const goodName = (s: string) => s !== "" && !s.startsWith(".") && !/[/\\\0]/.test(s);
/** A segment of a file's path: a good name that isn't a secret's. */
const goodSegment = (s: string) => goodName(s) && !SECRET_NAME.test(s);

/**
 * The instruction files agents read, and nothing else on disk: the global `CLAUDE.md` in the
 * Claude folder (`~/.claude`), the text files of each skill in its `skills/` folder, and the
 * `CLAUDE.md` or `AGENTS.md` at a given (item) folder's root. Every path is resolved by realpath and must stay
 * inside its root, so a symlink can't lead outside. Saves need the version the file was loaded at.
 */
export class InstructionsStore {
  readonly skillsDir: string;
  readonly stylesDir: string;

  constructor(readonly claudeDir: string) {
    this.skillsDir = join(claudeDir, "skills");
    this.stylesDir = join(claudeDir, "output-styles");
  }

  global(): InstructionFile {
    return read(this.claudeDir, CLAUDE_MD, { mayBeAbsent: true });
  }

  saveGlobal(version: string, body: string): InstructionFile {
    return save(this.claudeDir, CLAUDE_MD, version, body);
  }

  /**
   * Every skill folder (real folders only, not hidden), with its SKILL.md description, or a hook's with its
   * manifest's.
   */
  skills(): SkillSummary[] {
    return dirents(this.skillsDir)
      .filter((e) => e.isDirectory() && goodName(e.name))
      .map((e) => ({ name: e.name, ...describe(join(this.skillsDir, e.name)) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  createSkill(name: string, description: string, body = ""): InstructionFile {
    SkillName.parse(name);
    mkdirSync(this.skillsDir, { recursive: true });
    const folder = join(this.skillsDir, name);
    try {
      mkdirSync(folder);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST")
        throw new ExistsError(`There's already a skill or hook named ${name}`);
      throw e;
    }
    const doc = new Document({ name, description });
    try {
      return save(folder, SKILL_MD, ABSENT_VERSION, withFrontmatter(doc, body));
    } catch (e) {
      // No half-made skill left behind.
      rmSync(folder, { recursive: true });
      throw e;
    }
  }

  /** Deletes the skill's whole folder. */
  deleteSkill(name: string) {
    rmSync(this.skillFolder(name), { recursive: true });
  }

  /** The skill's text files, relative to its folder: secrets, hidden and binary files left out. */
  skillFiles(name: string): string[] {
    const root = this.skillFolder(name);
    const out: string[] = [];
    const walk = (rel: string) => {
      for (const e of dirents(join(root, rel))) {
        if (!goodSegment(e.name)) continue;
        const path = rel ? `${rel}/${e.name}` : e.name;
        // Folders are walked only when real (a linked one could loop); a linked file only if it stays inside.
        if (e.isDirectory()) walk(path);
        else if (textFile(root, path)) out.push(path);
      }
    };
    walk("");
    return out.sort();
  }

  skillFile(name: string, path: string): InstructionFile {
    return read(this.skillFolder(name), path);
  }

  /** Saves one of the skill's existing files. */
  saveSkillFile(name: string, path: string, version: string, body: string): InstructionFile {
    const root = this.skillFolder(name);
    if (!exists(join(root, checkedRelative(path)))) throw new NotFoundError(`no file ${path}`);
    return save(root, path, version, body);
  }

  /** The skill's SKILL.md as its description and instructions. */
  skill(name: string): DescribedFile {
    return readDescribed(this.skillFolder(name), SKILL_MD, name);
  }

  saveSkill(name: string, version: string, edit: SaveDescribedFileRequest): DescribedFile {
    return saveDescribed(this.skillFolder(name), SKILL_MD, name, version, edit);
  }

  /** Claude Code's own output styles, then the files in `output-styles/`, and which one is active. */
  outputStyles(): OutputStyleList {
    const files = dirents(this.stylesDir)
      .filter((e) => e.name.endsWith(".md") && OutputStyleId.safeParse(e.name.slice(0, -3)).success)
      .flatMap((e) => {
        const id = e.name.slice(0, -3);
        try {
          const { name, description } = this.outputStyle(id);
          return [{ id, name, ...(description && { description }) }];
        } catch (e) {
          // A link out of the folder or to a secret stays out of the list; a bad file is shown to be fixed or deleted.
          if (!(e instanceof BadFileError)) return [];
          return [{ id, name: id, error: e.message }];
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return { styles: [...BUILTIN_STYLES, ...files], active: this.activeStyle() };
  }

  outputStyle(id: string): DescribedFile {
    return readDescribed(this.stylesDir, styleFile(id), id);
  }

  /** Never overwrites: an existing id or name is an ExistsError. */
  createOutputStyle({ id, name, description, body }: CreateOutputStyleRequest): DescribedFile {
    // The active style setting names a style, so two can't share a name.
    if (this.outputStyles().styles.some((s) => sameName(s.name, name)))
      throw new ExistsError(`an output style named ${name} exists`);
    mkdirSync(this.stylesDir, { recursive: true });
    const doc = new Document({ name, ...(description && { description }) });
    try {
      save(this.stylesDir, styleFile(id), ABSENT_VERSION, withFrontmatter(doc, body));
    } catch (e) {
      if (e instanceof StaleFileError) throw new ExistsError(`an output style named ${id} exists`);
      throw e;
    }
    return this.outputStyle(id);
  }

  saveOutputStyle(id: string, version: string, edit: SaveDescribedFileRequest): DescribedFile {
    return saveDescribed(this.stylesDir, styleFile(id), id, version, edit);
  }

  /** Deletes the style's file; if it was the active one, Default is. */
  deleteOutputStyle(id: string) {
    const path = join(this.stylesDir, styleFile(id));
    if (!exists(path)) throw new NotFoundError(`no output style ${id}`);
    const { name } = this.outputStyles().styles.find((s) => s.id === id) ?? { name: id };
    rmSync(path);
    // Deleting the active style makes Default active, rather than a setting naming nothing.
    if (sameName(this.activeStyle(), name)) this.setActiveStyle(DEFAULT_STYLE);
  }

  /**
   * What the active output style says, for an agent CLI that doesn't read it itself; nothing for Claude Code's
   * own styles, or if it can't be read.
   */
  activeStyleText(): string | undefined {
    try {
      const active = this.activeStyle();
      const style = this.outputStyles().styles.find((s) => !s.builtin && sameName(s.name, active));
      return style && this.outputStyle(style.id).body.trim();
    } catch {
      return undefined;
    }
  }

  /** The active output style's name: `outputStyle` in the Claude folder's settings.json, else Default. */
  activeStyle(): string {
    const { outputStyle } = this.settings().data;
    return typeof outputStyle === "string" && outputStyle ? outputStyle : DEFAULT_STYLE;
  }

  /** Makes the style named `name` the one new agents use; Default takes the setting out. */
  setActiveStyle(name: string) {
    const style = this.outputStyles().styles.find((s) => sameName(s.name, name));
    if (!style) throw new NotFoundError(`no output style named ${name}`);
    const { file, data } = this.settings();
    if (style.builtin && style.name === DEFAULT_STYLE) delete data.outputStyle;
    else data.outputStyle = style.name;
    save(this.claudeDir, SETTINGS, file.version, `${JSON.stringify(data, null, 2)}\n`);
  }

  /** The Claude folder's settings.json and what it holds; a file that isn't a JSON object can't be edited. */
  private settings(): { file: InstructionFile; data: Record<string, unknown> } {
    const file = read(this.claudeDir, SETTINGS, { mayBeAbsent: true });
    if (file.version === ABSENT_VERSION) return { file, data: {} };
    let data: unknown;
    try {
      data = JSON.parse(file.body);
    } catch {
      throw new BadSettingsError(`${SETTINGS} isn't valid JSON`);
    }
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new BadSettingsError(`${SETTINGS} isn't a JSON object`);
    return { file, data: data as Record<string, unknown> };
  }

  /** A skill's folder: a real folder in `skills/`, never a link. */
  private skillFolder(name: string) {
    if (!goodName(name)) throw new BadPathError(`invalid skill name ${name}`);
    const folder = join(this.skillsDir, name);
    if (!isRealFolder(folder)) throw new NotFoundError(`no skill named ${name}`);
    return folder;
  }
}

const styleFile = (id: string) => {
  if (!OutputStyleId.safeParse(id).success) throw new BadPathError(`invalid output style ${id}`);
  return `${id}.md`;
};

/** Frontmatter, then the body after a blank line. */
const withFrontmatter = (doc: Document, body: string) => {
  const text = body.replace(/^\s*\n/, "").trimEnd();
  return `---\n${doc.toString()}---\n${text ? `\n${text}\n` : "\n"}`;
};

/** A described file's frontmatter and body (without the blank line after it); a file with no frontmatter is all body. */
function splitDescribed(text: string): { doc: Document; data: Record<string, unknown>; body: string } {
  try {
    const split = parseFrontmatter(text);
    return { ...split, body: split.body.replace(/^\s*\n/, "") };
  } catch (e) {
    if (e instanceof FrontmatterError && !text.startsWith("---"))
      return { doc: new Document({}), data: {}, body: text };
    throw new BadFileError(`its frontmatter doesn't parse: ${(e as Error).message}`);
  }
}

/** `root/rel` as its name (`fallback` if the frontmatter has none), description and body. */
function readDescribed(root: string, rel: string, fallback: string): DescribedFile {
  const { path, body: text, version } = read(root, rel);
  const { data, body } = splitDescribed(text);
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  return {
    path,
    name: str(data.name) ?? fallback,
    description: str(data.description) ?? "",
    body,
    version,
  };
}

/** Saves a described file's description and body over the version it was loaded at, keeping the rest of its frontmatter. */
function saveDescribed(
  root: string,
  rel: string,
  fallback: string,
  version: string,
  { description, body }: SaveDescribedFileRequest,
): DescribedFile {
  const { body: text } = read(root, rel);
  const { doc } = splitDescribed(text);
  if (description) doc.set("description", description);
  else doc.delete("description");
  save(root, rel, version, withFrontmatter(doc, body));
  return readDescribed(root, rel, fallback);
}

/** `rel` checked segment by segment; absolute paths and `..` are refused. */
function checkedRelative(rel: string) {
  if (!rel.split("/").every(goodSegment)) throw new BadPathError(`invalid path ${rel}`);
  return rel;
}

/**
 * The real path of `path`, which must be `root`'s real path or inside it. What it resolves to is
 * held to the same rules as the name asked for, so a link can't lead to a hidden or secret file.
 */
function inside(root: string, path: string) {
  let realRoot: string;
  let real: string;
  try {
    realRoot = realpathSync(root);
    real = realpathSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new NotFoundError(`${path} doesn't resolve`);
    throw e;
  }
  if (real === realRoot) return real;
  const rel = relative(realRoot, real);
  if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel) || !rel.split(sep).every(goodSegment))
    throw new BadPathError(`${path} leads outside ${root} or to a file that isn't allowed`);
  return real;
}

/** The real path of `root/rel` and its text, or undefined if there's no such file. */
function resolveFile(root: string, rel: string): { real: string; text: string } | undefined {
  const path = join(root, checkedRelative(rel));
  if (!exists(path)) return undefined;
  const real = inside(root, path);
  if (!statSync(real).isFile()) throw new BadPathError(`${rel} isn't a file`);
  const text = decodeText(readFileSync(real));
  if (text === undefined) throw new BadPathError(`${rel} isn't a text file`);
  return { real, text };
}

export function read(root: string, rel: string, { mayBeAbsent = false } = {}): InstructionFile {
  const path = join(root, rel);
  const found = resolveFile(root, rel);
  if (found) return { path, body: found.text, version: versionOf(found.text) };
  if (!mayBeAbsent) throw new NotFoundError(`no file ${rel}`);
  return { path, body: "", version: ABSENT_VERSION };
}

/**
 * Replaces `root/rel` all at once (through a temporary file beside it, keeping its mode), if it's
 * still at `version`. ABSENT_VERSION creates it, and is stale if a file has appeared since.
 */
export function save(root: string, rel: string, version: string, body: string): InstructionFile {
  const path = join(root, rel);
  const found = resolveFile(root, rel);
  if ((found ? versionOf(found.text) : ABSENT_VERSION) !== version)
    throw new StaleFileError(`${rel} has changed since it was loaded`);
  // A new file goes in its folder's real path, which must be inside too.
  const target = found?.real ?? join(inside(root, dirname(path)), basename(path));
  const mode = found ? statSync(found.real).mode & 0o777 : 0o644;
  const tmp = join(dirname(target), `.${randomUUID()}.tmp`);
  writeFileSync(tmp, body, { mode, flag: "wx" });
  // The umask applies to a new file's mode; the file it replaces keeps its own exactly.
  if (found) chmodSync(tmp, mode);
  renameSync(tmp, target);
  return { path, body, version: versionOf(body) };
}

/** The file's text if it's UTF-8 with no NUL bytes (so not binary). */
function decodeText(bytes: Buffer) {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Whether `root/rel` is a text file that resolves inside `root`. */
function textFile(root: string, rel: string) {
  try {
    return resolveFile(root, rel) !== undefined;
  } catch (e) {
    if (e instanceof BadPathError || e instanceof NotFoundError) return false;
    throw e;
  }
}

/** The description in a skill's SKILL.md, read with the same checks as any of its files. */
function describe(folder: string): { description?: string; hook?: boolean } {
  try {
    const text = resolveFile(folder, SKILL_MD)?.text;
    if (text === undefined) return describeHook(folder);
    const { description } = parseFrontmatter(text).data;
    return typeof description === "string" ? { description } : {};
  } catch {
    return {};
  }
}

/** What a folder without a SKILL.md is, if it's a hook. */
function describeHook(folder: string): { description?: string; hook?: boolean } {
  if (!isHookFolder(folder)) return {};
  try {
    const manifest = realpathSync(join(folder, HOOK_MANIFEST));
    // Never through a link out of the folder, nor anything that could block the read.
    if (!manifest.startsWith(realpathSync(folder) + sep) || !statSync(manifest).isFile()) return { hook: true };
    const { description } = JSON.parse(readFileSync(manifest, "utf8"));
    return { hook: true, ...(typeof description === "string" && { description }) };
  } catch {
    return { hook: true };
  }
}

function dirents(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** Whether `path` itself (not what a link points to) is a real folder. */
function isRealFolder(path: string) {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Like existsSync, but a dangling symlink counts too. */
function exists(path: string) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}
