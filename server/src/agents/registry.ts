import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { AgentSession, type acp, RoleFields, RoleId } from "@meatspace/shared";
import { z } from "zod";
import { SESSION_ID } from "../activity/log";
import { isPrivatePath } from "../claude-accounts/paths";
import { addNew, type SpaceState } from "../handover/state";
import { writeJsonFile } from "../json-file";

/**
 * What's persisted about a session. Its history lives in Claude's own transcript. A session from
 * a role keeps the role's settings as they were when it started, to pass again when it's reloaded.
 */
export const SessionRecord = AgentSession.pick({
  id: true,
  cwd: true,
  title: true,
  createdAt: true,
  lastPromptAt: true,
  spaceId: true,
  host: true,
  cli: true,
  handover: true,
  context: true,
}).extend({
  /** Handed over without its conversation (see handover/): it isn't loaded, and a new one takes its place. */
  lost: z.boolean().optional(),
  /** The sessions before it whose chats show above its own, as it took over from one that was `lost`. */
  earlier: z.array(z.string()).optional(),
  /** The permission mode it was last in, restored when it's loaded. */
  mode: z.string().optional(),
  /**
   * A message from another Meatspace came in and the user hasn't written since: it can only ask (see held.ts).
   * `askedAt`: when the turn that message started ended. `inAsk`: an older version left its agent in Ask mode.
   */
  held: z
    .object({
      to: z.array(z.string()),
      report: z.boolean().optional(),
      askedAt: z.string().optional(),
      heldAt: z.string().optional(),
      inAsk: z.boolean().optional(),
    })
    .optional(),
  /** What the hook that holds it was loaded with (see held.ts); without one it can't be held until reloaded. */
  guard: z.string().optional(),
  /** Only read from before 599: the mode to go back to from the Ask mode a turn over a link put it in. */
  modeBefore: z.string().optional(),
  /** The model picked for it in the App, restored when it's loaded. */
  model: z.string().optional(),
  /** The thinking level picked for it in the App, restored when it's loaded. */
  effort: z.string().optional(),
  /**
   * The permission modes and models the agent last offered, so they show (and can be picked, to
   * apply on its next load) while it isn't loaded.
   */
  offered: z
    .object({
      modes: AgentSession.shape.modes,
      model: AgentSession.shape.model,
      effort: AgentSession.shape.effort,
      /** Its slash commands, so the `/` menu works while it's asleep. */
      commands: z.array(z.custom<acp.AvailableCommand>((v) => typeof v === "object" && v !== null)).optional(),
    })
    .optional(),
  /**
   * Waiting for its agent CLI's login, which expired, with the turn that failed for it, if one did
   * (its text, and whether it came from the user), to run again after the login. Kept across restarts.
   * `unstarted`: the CLI refused to start the session at all, so it only holds the space's messages until
   * a new one replaces it after the login.
   */
  loginWait: z
    .object({
      retry: z.object({ text: z.string(), fromUser: z.boolean(), update: z.boolean().optional() }).optional(),
      unstarted: z.boolean().optional(),
    })
    .optional(),
  /**
   * The usage limit cut its turn off, and nothing has happened to it since: to be resumed once the
   * limit resets, not before `notBefore` if that's known. Kept across restarts.
   */
  limit: z.object({ notBefore: z.string().optional() }).optional(),
  /** When it was last resumed after the limit, so one cut off again with no known reset waits. */
  limitResumedAt: z.string().optional(),
  /** Put to sleep, so it isn't loaded just to be shown, even after a restart. */
  asleep: z.boolean().optional(),
  /** The list of workflows it was last told (its hash), so it's told again only once that changes. */
  workflowsTold: z.string().optional(),
  /** The reply format it was last told of, if ever another than its instructions' default. */
  replyFormatTold: z.string().max(80).optional(),
  /** The workflow it was last given (see ../flows/context.ts). */
  workflowFollowed: z.object({ id: z.string(), reminded: z.boolean().optional() }).optional(),
  role: z.object({ id: z.string(), version: z.string(), settings: RoleFields }).optional(),
});
export type SessionRecord = z.infer<typeof SessionRecord>;

/** The sessions we know about, in `<config>/sessions.json`. */
export class Registry {
  private readonly file: string;
  private records: SessionRecord[];

  constructor(dataDir: string) {
    this.file = join(dataDir, "sessions.json");
    this.records = existsSync(this.file)
      ? z
          .array(SessionRecord)
          .parse(JSON.parse(readFileSync(this.file, "utf8")))
          .map(fromAsk)
      : [];
  }

  list(): readonly SessionRecord[] {
    return this.records;
  }

  get(id: string): SessionRecord | undefined {
    return this.records.find((r) => r.id === id);
  }

  add(record: SessionRecord) {
    this.records = [...this.records, record];
    this.save();
  }

  update(id: string, patch: Partial<Omit<SessionRecord, "id">>) {
    this.records = this.records.map((r) => (r.id === id ? { ...r, ...patch } : r));
    this.save();
  }

  remove(id: string) {
    this.records = this.records.filter((r) => r.id !== id);
    this.save();
  }

  /** Writes to a temporary file and renames it over the old one, so a crash never leaves half a file. */
  private save() {
    // Owner-only, like auth.json: titles summarise the chats.
    writeJsonFile(this.file, this.records);
  }

  /** See handover/state.ts. */
  handover(): SpaceState<SessionRecord[]> {
    return {
      schema: z.array(SessionRecord),
      // Who may be answered is by this side's links: no other Meatspace's to hear.
      export: ({ sessions }) =>
        this.records
          .filter((r) => sessions.has(r.id))
          .map(({ guard: _, held, ...r }) => ({ ...r, ...(held && { held: { to: [], askedAt: held.askedAt } }) })),
      import: (part, { spaces, sessions, logs, mode, folder, lost, role: named }) => {
        for (const { id, role } of part) {
          if (!SESSION_ID.test(id)) throw new Error(`bad session id: ${id}`);
          if (role) RoleId.parse(role.id);
        }
        const arriving = part
          .filter((r) => sessions.has(r.id) && !this.get(r.id) && r.spaceId && spaces.has(r.spaceId))
          .map(
            ({
              host: _,
              loginWait: __,
              limit: ___,
              limitResumedAt: ____,
              offered: _____,
              lost: ______,
              earlier,
              modeBefore,
              guard: _______,
              role,
              ...r
            }) => ({
              ...r,
              asleep: true,
              cwd: lost.has(r.id) ? r.cwd : folder(r.cwd),
              ...(lost.has(r.id) && { lost: true }),
              // Only logs that came along, never one of this side's.
              ...(earlier && { earlier: earlier.filter((id) => logs.has(id)) }),
              mode: mode(modeBefore ?? r.mode),
              // From before 599, held by being in Ask mode: it still is.
              ...(modeBefore && { held: { to: [] } }),
              ...(role && {
                role: {
                  ...role,
                  id: named(role.id),
                  settings: { ...role.settings, permissionMode: mode(role.settings.permissionMode) },
                },
              }),
            }),
          );
        this.records = addNew(this.records, arriving, (r) => r.id);
        this.save();
      },
      drop: ({ sessions }) => {
        this.records = this.records.filter((r) => !sessions.has(r.id));
        this.save();
      },
    };
  }
}

/** One held by being put in Ask mode, before 599: held as now, with its own mode back once its agent has the hook. */
const fromAsk = ({ modeBefore, ...record }: SessionRecord): SessionRecord =>
  modeBefore ? { ...record, mode: modeBefore, held: { to: [], inAsk: true } } : record;

export class FolderError extends Error {}

/**
 * Resolves a working folder by realpath and checks it is an existing directory at or under one
 * of `roots`, so symlinks and `..` can't escape them.
 */
export function resolveWorkingFolder(path: string, roots: readonly string[]): string {
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    throw new FolderError(`no such folder: ${path}`);
  }
  if (!statSync(real).isDirectory()) throw new FolderError(`not a folder: ${path}`);
  const inside = roots.some((root) => {
    if (!existsSync(root)) return false;
    const rel = relative(realpathSync(root), real);
    return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  });
  if (!inside) throw new FolderError(`${path} is not under an allowed folder (${roots.join(", ")})`);
  if (isPrivatePath(real)) throw new FolderError(`${path} is where logins are kept, which no space can use`);
  return real;
}
