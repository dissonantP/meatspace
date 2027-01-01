import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BadRole, type CreateRoleRequest, type Role, type RoleFields, RoleId } from "@meatspace/shared";
import { editSettings, loadSettings } from "../settings";
import { versionOf } from "../version";
import { type ParsedRole, parseRole, serializeRole } from "./format";

export class RoleNotFoundError extends Error {}
/** Create found a role with that id already. */
export class RoleExistsError extends Error {}
/** The role's file doesn't parse, so it can't be used. */
export class BrokenRoleError extends Error {}
/** The version sent isn't the file's current one: someone else changed it since it was loaded. */
export class StaleRoleError extends Error {}

/**
 * Roles are the user's Claude agents, files in `<claude>/agents/<id>.md`. The files are the source
 * of truth, so every call reads them again and hand edits show up at once. Which role is the
 * default is Meatspace's own setting (`defaultRole` in `<config>/settings.json`). Each
 * check-then-write is synchronous, so two requests can't interleave inside one.
 */
export class RoleStore {
  constructor(
    /** The Claude agents folder. */
    readonly dir: string,
    /** Meatspace's config folder, whose settings hold the default role. */
    private readonly configDir: string,
  ) {}

  /** Every role, by id; files that don't parse are listed with their error. */
  list(): (Role | BadRole)[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    const defaultId = this.defaultId();
    return names
      .filter((n) => n.endsWith(".md") && !n.startsWith("."))
      .sort()
      .map((n) => n.slice(0, -3))
      .map((id) =>
        RoleId.safeParse(id).success
          ? markDefault(this.read(id)?.role, defaultId)
          : { id, version: "", error: "the file name isn't a valid id (lowercase letters, digits and dashes)" },
      )
      .filter((r) => r !== undefined);
  }

  get(id: string): Role | BadRole | undefined {
    return markDefault(this.read(id)?.role, this.defaultId());
  }

  /** The default role's id, if one is set. */
  defaultId(): string | undefined {
    return loadSettings(this.configDir).defaultRole;
  }

  /** Makes the role the default; it must exist and parse. */
  setDefault(id: string) {
    this.load(id);
    editSettings(this.configDir, (raw) => {
      raw.defaultRole = id;
    });
  }

  /** Leaves no default role, if `id` is the default. */
  clearDefault(id: string) {
    if (this.defaultId() === id)
      editSettings(this.configDir, (raw) => {
        delete raw.defaultRole;
      });
  }

  /** A role that parses, for starting a session (just its file, not whether it's the default); throws if it's missing or broken. */
  load(id: string): Role {
    const role = this.read(id)?.role;
    if (!role) throw new RoleNotFoundError(`no role ${id}`);
    if ("error" in role) throw new BrokenRoleError(`role ${id} doesn't parse: ${role.error}`);
    return role;
  }

  /** The role's file as it is, if there is one. */
  text(id: string): string | undefined {
    if (!RoleId.safeParse(id).success) return undefined;
    try {
      return readFileSync(this.file(id), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
  }

  /** Never overwrites: an existing id fails with RoleExistsError. */
  create({ id, ...fields }: CreateRoleRequest): Role {
    this.add(id, serializeRole(fields));
    return this.loadMarked(id);
  }

  /** A new role file with this text. Never overwrites, as `create`. */
  add(id: string, text: string) {
    // Owner-only, like the rest of the config folder.
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = this.writeTemp(text);
    try {
      // link() fails if the name exists, where rename() would replace it.
      linkSync(tmp, this.file(id));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new RoleExistsError(`role ${id} already exists`);
      throw e;
    } finally {
      unlinkSync(tmp);
    }
  }

  /** Replaces the role's fields, keeping the rest of the file. A broken file can be overwritten. */
  update(id: string, version: string, fields: RoleFields): Role {
    const current = this.current(id, version);
    renameSync(this.writeTemp(serializeRole(fields, current.parsed)), this.file(id));
    return this.loadMarked(id);
  }

  /** Deleting the default role leaves no default. */
  delete(id: string, version: string) {
    this.current(id, version);
    unlinkSync(this.file(id));
    this.clearDefault(id);
  }

  private loadMarked(id: string) {
    return markDefault(this.load(id), this.defaultId());
  }

  private current(id: string, version: string) {
    const found = this.read(id);
    if (!found) throw new RoleNotFoundError(`no role ${id}`);
    if (found.role.version !== version) throw new StaleRoleError(`role ${id} has changed since it was loaded`);
    return found;
  }

  private read(id: string): { role: Role | BadRole; parsed?: ParsedRole } | undefined {
    if (!RoleId.safeParse(id).success) return undefined;
    let text: string;
    try {
      text = readFileSync(this.file(id), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      // E.g. a folder named x.md: listed as broken rather than failing the whole list.
      return { role: { id, version: "", error: `can't read the file: ${(e as Error).message}` } };
    }
    const version = versionOf(text);
    try {
      const parsed = parseRole(text);
      return { role: { id, version, ...parsed.fields }, parsed };
    } catch (e) {
      return { role: { id, version, error: (e as Error).message } };
    }
  }

  private file(id: string) {
    return join(this.dir, `${id}.md`);
  }

  /** A temp file next to the roles (so link and rename stay on one file system); not a .md, so never listed. */
  private writeTemp(text: string) {
    const tmp = join(this.dir, `.${randomUUID()}.tmp`);
    writeFileSync(tmp, text, { mode: 0o600 });
    return tmp;
  }
}

const markDefault = <R extends Role | BadRole | undefined>(role: R, defaultId: string | undefined): R =>
  role && !("error" in role) && role.id === defaultId ? { ...role, default: true } : role;
