import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  generated,
  type HeldFile,
  HOOK_CONFIG,
  hookConfig,
  hookFolders,
  itemOf,
  runsCode,
  SECRET_NAMED_SINCE,
  SHARED_LIMITS,
  SHARED_TYPES,
  type SharedFile,
  type SharedItem,
  type SharedItemContent,
  type SharedSet,
  SharedState,
  type SharedType,
  SharedTypeId,
  type Sharing as SharingInfo,
  secretNamed,
} from "@meatspace/shared";
import { z } from "zod";
import { writeJsonFile } from "../json-file";
import { moveHook, settingsHooks } from "./settings-hooks";
import { type SharedFiles, sharedFiles } from "./shared-set";

/** The item isn't as the user saw it, or isn't there. */
export class ChangedItemError extends Error {}

const Settings = z.object({
  /** Whether a type waits for approval, where the user said otherwise than by default. */
  review: z.partialRecord(SharedTypeId, z.boolean()).default({}),
  /** By item, the machines it's unticked for. */
  off: z.record(z.string(), z.array(z.string())).default({}),
  /** By item, the machines that keep their own version of it. */
  own: z.record(z.string(), z.array(z.string())).default({}),
  /**
   * The files whose name suggests a secret that the user has copied anyway: by path, a hash of what was in it then.
   * Null once it's found changed, which allows nothing: only that it was copied is kept.
   */
  anyway: z.record(z.string(), z.string().nullable()).default({}),
  /** By machine, how sharing with it went last. */
  machines: z.record(z.string(), SharedState).default({}),
});
type Settings = z.infer<typeof Settings>;

export type Item = { id: string; type: SharedType; name: string; files: SharedFile[] };

export function items(files: SharedFile[]): Map<string, Item> {
  const hooks = hookFolders(files.map((f) => f.path));
  const found = new Map<string, Item>();
  for (const file of files) {
    const of = itemOf(file.path, hooks);
    const item = found.get(of.id) ?? { ...of, files: [] };
    item.files.push(file);
    found.set(of.id, item);
  }
  return found;
}

/** Of everything a machine would be given of it; "" for one that isn't there. */
export const hashOf = (item: Item | undefined) =>
  item
    ? createHash("sha256")
        .update(JSON.stringify(item.files.map((f) => [f.path, f.data, !!f.executable]).sort()))
        .digest("hex")
    : "";

const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

const textOf = (file: SharedFile | undefined) => file && Buffer.from(file.data, "base64").toString("utf8");

/**
 * What's shared and what of it the machines get: which types wait for the user's approval, the boxes unticked, and,
 * in `<config>/approved/`, what was approved, laid out as in the Claude folder. Only the user changes any of it.
 */
export class Sharing {
  private readonly file: string;
  private readonly approvedDir: string;

  constructor(
    private readonly claudeDir: string,
    configDir: string,
  ) {
    this.file = join(configDir, "sharing.json");
    this.approvedDir = join(configDir, "approved");
  }

  /** Whether the type waits for approval: what runs code does, unless the user switched that off. */
  reviewed(type: SharedType, settings = this.settings()): boolean {
    return settings.review[type] ?? runsCode(type);
  }

  /**
   * The set's files for a machine, and what of them it's to leave as it has it. `release` is of its client: an older
   * one is sent no file whose name suggests a secret.
   */
  setFor(
    machine: string,
    code: boolean,
    release?: number,
  ): { set: Pick<SharedSet, "files" | "held" | "secretNamed">; left: SharedFiles["left"] } {
    const { live, approved, left: here, settings } = this.look();
    const takes = release !== undefined && release >= SECRET_NAMED_SINCE;
    const files: SharedFile[] = [];
    const marked: string[] = [];
    const left = [...here];
    const held: string[] = [];
    const leave = (path: string, why: string) => {
      if (!left.some((l) => l.path === path)) left.push({ path, why });
    };
    for (const item of this.chosen(settings, live, approved)) {
      if ((runsCode(item.type) && !code) || settings.off[item.id]?.includes(machine)) continue;
      const folder = item.type === "skills" || item.type === "hooks" ? `skills/${item.name}` : undefined;
      // Held rather than left out, which would take away what was written there.
      if (settings.own[item.id]?.includes(machine)) {
        held.push(folder ?? item.files[0]?.path ?? "");
        continue;
      }
      // Of what was approved, only what the user still has copied goes, and only to a client that takes it.
      const refused = new Map<string, string>();
      for (const file of item.files.filter((f) => secretNamed(f.path)))
        if (settings.anyway[file.path] !== sha(Buffer.from(file.data, "base64")))
          refused.set(file.path, "it isn't copied any more");
        else if (!takes) refused.set(file.path, "its client needs an update to take it");
      for (const [path, why] of refused) leave(path, why);
      // Half a hook may guard nothing, so it's held whole.
      const changed = Object.entries(settings.anyway).some(
        ([path, hash]) => hash === null && path.startsWith(`${folder}/`),
      );
      if (item.type === "hooks" && folder && (refused.size || changed)) {
        held.push(folder);
        continue;
      }
      for (const file of item.files) {
        if (refused.has(file.path)) continue;
        files.push(file);
        if (secretNamed(file.path)) marked.push(file.path);
      }
    }
    const kept = [...left.map((l) => l.path), ...held].filter(Boolean);
    return { set: { files, held: kept, ...(marked.length && { secretNamed: marked }) }, left };
  }

  /** The items the machines are sent: as approved for a type that's reviewed, one to a folder. */
  private *chosen(settings: Settings, live: Map<string, Item>, approved: Map<string, Item>): Generator<Item> {
    /** The folders already taken, so that what's approved and what's there now don't end up in one. */
    const taken = new Set<string>();
    for (const [reviewed, from] of [
      [true, approved],
      [false, live],
    ] as const)
      for (const item of from.values()) {
        if (this.reviewed(item.type, settings) !== reviewed) continue;
        // Whatever their case: on some disks that's one folder.
        const folder = item.type === "skills" || item.type === "hooks" ? `skills/${item.name.toLowerCase()}` : item.id;
        if (taken.has(folder)) continue;
        taken.add(folder);
        yield item;
      }
  }

  /**
   * The files at `paths` as a machine that takes them would be given them: as approved for a type that's reviewed. One
   * that isn't shared isn't given. `modified` is when it changed here, where what's given is what's here now.
   */
  given(paths: readonly string[]): { path: string; file: SharedFile; modified?: string }[] {
    const { live, approved, settings } = this.look();
    const wanted = new Set(paths);
    const now = new Map([...live.values()].flatMap((item) => item.files.map((f) => [f.path, f.data])));
    const sent = [...this.chosen(settings, live, approved)].flatMap((item) => item.files);
    return sent
      .filter((f) => wanted.has(f.path))
      .map((file) => ({
        path: file.path,
        file,
        ...(now.get(file.path) === file.data && {
          modified: statSync(join(this.claudeDir, file.path)).mtime.toISOString(),
        }),
      }));
  }

  /** Every item, there now or only approved, and whether it waits. */
  list(): Pick<SharingInfo, "items" | "reviewed" | "left" | "sentAnyway"> {
    const { live, approved, left, held, settings } = this.look();
    const sendable = new Set(held.map((f) => f.path));
    const all = new Map([...approved, ...live]);
    return {
      reviewed: Object.fromEntries(
        SHARED_TYPES.map((t) => [t.id, this.reviewed(t.id, settings)]),
      ) as SharingInfo["reviewed"],
      items: [...all.values()]
        .map(({ id, type, name }): SharedItem => {
          const waiting = this.reviewed(type, settings) && waitingOf(live.get(id), approved.get(id), left);
          const hash = waiting ? hashOf(live.get(id)) : undefined;
          const [off, own] = [settings.off[id] ?? [], settings.own[id] ?? []];
          return { id, type, name, off, own, ...(waiting && { waiting, hash }) };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
      left: left.map((l) =>
        sendable.has(l.path) ? { ...l, sendable: true, ...(settings.anyway[l.path] === null && { changed: true }) } : l,
      ),
      // Every one the user had copied, changed since or not, so each can be taken back.
      sentAnyway: Object.keys(settings.anyway).sort(),
    };
  }

  /** A file held for its name only, as it is now, for the user to look at. */
  held(path: string): HeldFile {
    const { file, data } = this.heldFile(path);
    return { path, hash: sha(data), ...(isText(file) && { text: data.toString("utf8") }) };
  }

  /** The item such a file would be of. */
  heldItem(path: string) {
    const { live, held } = this.look(path);
    if (!held.some((f) => f.path === path)) throw notHeld();
    const all = [...[...live.values()].flatMap((i) => i.files), ...held];
    return itemOf(path, hookFolders(all.map((f) => f.path)));
  }

  /** Has a held file copied, as the user saw it, by its `hash`; refused if it has changed since. */
  sendAnyway(path: string, hash: string) {
    if (sha(this.heldFile(path).data) !== hash)
      throw new ChangedItemError("it has changed since you looked: look again");
    const settings = this.settings();
    settings.anyway[path] = hash;
    this.save(settings);
  }

  /** Stops copying a file; the machines that have it keep it. */
  holdBack(path: string) {
    const settings = this.settings();
    delete settings.anyway[path];
    this.save(settings);
  }

  private heldFile(path: string) {
    const file = this.look(path).held.find((f) => f.path === path)?.file;
    if (!file) throw notHeld();
    return { file, data: Buffer.from(file.data, "base64") };
  }

  /** The hooks of settings.json; none of one that can't be read, which mustn't take the rest down. */
  settingsHooks() {
    try {
      return settingsHooks(this.claudeDir);
    } catch {
      return [];
    }
  }

  moveHook(id: string, name: string) {
    moveHook(this.claudeDir, id, name);
  }

  /** An item's files, now and as approved, for the user to judge. */
  content(id: string): SharedItemContent {
    const { live, approved, held } = this.look();
    const now = live.get(id);
    const before = approved.get(id);
    if (!now && !before) throw new ChangedItemError(`no item ${id}`);
    const paths = [...new Set([now, before].flatMap((i) => i?.files.map((f) => f.path) ?? []))].sort();
    const at = (item: Item | undefined, path: string) => textOf(item?.files.find((f) => f.path === path));
    const config = (now ?? before)?.type === "hooks" ? textOf((now ?? before)?.files.find(isHookConfig)) : undefined;
    const hook = config === undefined ? undefined : hookConfig(config);
    // What runs has to be readable to be judged.
    const binary = now && runsCode(now.type) && now.files.some((f) => !isText(f));
    // Approving a hook without a file it had, which is still here, would be of a mix no one saw.
    const gone =
      before?.type === "hooks" ? before.files.find((f) => held.some((h) => h.path === f.path))?.path : undefined;
    const why = gone
      ? `${gone} is held back: copy it again first`
      : binary
        ? "a file of it isn't text"
        : hook && "why" in hook
          ? hook.why
          : undefined;
    return {
      id,
      hash: hashOf(now),
      files: paths.map((path) => {
        const [text, was] = [at(now, path), at(before, path)];
        const executable = now?.files.find((f) => f.path === path)?.executable;
        return {
          path,
          ...(text !== undefined && { now: text }),
          ...(was !== undefined && { approved: was }),
          ...(executable && { executable }),
        };
      }),
      ...(hook && "handlers" in hook && { events: [...new Set(hook.handlers.map((h) => h.event))] }),
      ...(why && { why }),
    };
  }

  /** Approves the item as the user saw it, by its `hash`; refused if it has changed since. */
  approve(id: string, hash: string) {
    const { live, approved } = this.look();
    if (hashOf(live.get(id)) !== hash) throw new ChangedItemError("it has changed since you looked: look again");
    // Approving what no machine takes would take away the one they have.
    const { why } = this.content(id);
    if (why) throw new ChangedItemError(`the machines won't take it: ${why}`);
    this.keepApproved(live.get(id), approved.get(id));
  }

  tick(id: string, machine: string, on: boolean) {
    const settings = this.settings();
    const others = (settings.off[id] ?? []).filter((name) => name !== machine);
    const off = on ? others : [...others, machine];
    if (off.length) settings.off[id] = off;
    else delete settings.off[id];
    this.save(settings);
  }

  /** Has a machine keep its own version of an item, or take the shared one again. */
  keepOwn(id: string, machine: string, keep: boolean) {
    const settings = this.settings();
    const others = (settings.own[id] ?? []).filter((name) => name !== machine);
    const own = keep ? [...others, machine] : others;
    if (own.length) settings.own[id] = own;
    else delete settings.own[id];
    this.save(settings);
  }

  /** The paths of an item's files, as they are and as they were approved. */
  paths(id: string): string[] {
    const { live, approved } = this.look();
    return [...new Set([live.get(id), approved.get(id)].flatMap((i) => i?.files.map((f) => f.path) ?? []))];
  }

  /** Has a type wait for approval, or not. What's there when review starts counts as approved. */
  review(type: SharedType, on: boolean) {
    const { live, approved, settings } = this.look();
    if (this.reviewed(type, settings) === on) return;
    for (const item of new Set([...live.keys(), ...approved.keys()])) {
      const [now, before] = [live.get(item), approved.get(item)];
      if ((now ?? before)?.type === type) this.keepApproved(on ? now : undefined, before);
    }
    settings.review[type] = on;
    this.save(settings);
  }

  /** How sharing with the machine went last. */
  state(machine: string): SharedState | undefined {
    return this.settings().machines[machine];
  }

  record(machine: string, { kept, left, hooks, ...state }: SharedState) {
    const settings = this.settings();
    // A machine may still have one it was once sent, changed since: nothing to tell the user of.
    const told = <T extends { path: string }>(all: T[]) => all.filter((f) => !generated(f.path));
    // Cut to what's read back: a machine picks what's in these.
    settings.machines[machine] = {
      ...state,
      ...(kept && { kept: told(kept).slice(0, SHARED_LIMITS.files * 2) }),
      ...(left && { left: told(left).slice(0, SHARED_LIMITS.files * 2) }),
      ...(hooks && { hooks: hooks.slice(0, SHARED_LIMITS.files) }),
    };
    this.save(settings);
  }

  /**
   * What's here and what was approved, with the settings as they are after. Only this looks with the user's
   * exceptions (see offering.ts), and ends those of files that changed or are gone, so old content isn't let through
   * again.
   */
  private look(wanted?: string) {
    const settings = this.settings();
    const { anyway } = settings;
    const here = sharedFiles(
      this.claudeDir,
      (path, data) => Object.hasOwn(anyway, path) && anyway[path] === sha(data),
      wanted,
    );
    let ended = false;
    for (const [path, hash] of Object.entries(anyway)) {
      const file = here.files.find((f) => f.path === path);
      if (file && sha(Buffer.from(file.data, "base64")) === hash) continue;
      // Still here in some form, or it may be: that it was copied stays said.
      if (file || here.left.some((l) => path === l.path || path.startsWith(`${l.path}/`))) {
        if (hash === null) continue;
        anyway[path] = null;
      } else delete anyway[path];
      ended = true;
    }
    if (ended) this.save(settings);
    // Only approving puts anything there; what of it may still be copied is for `setFor`.
    const approved = sharedFiles(this.approvedDir, () => true);
    return { live: items(here.files), approved: items(approved.files), left: here.left, held: here.held, settings };
  }

  /** Makes `now` what's approved in place of `before`. */
  private keepApproved(now: Item | undefined, before: Item | undefined) {
    for (const { path } of before?.files ?? []) rmSync(join(this.approvedDir, path), { force: true });
    for (const item of [before, now])
      if (item?.type === "hooks" || item?.type === "skills")
        rmSync(join(this.approvedDir, "skills", item.name), { recursive: true, force: true });
    for (const { path, data, executable } of now?.files ?? []) {
      const to = join(this.approvedDir, path);
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      writeFileSync(to, Buffer.from(data, "base64"), { mode: executable ? 0o700 : 0o600 });
    }
  }

  private settings(): Settings {
    return Settings.parse(existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {});
  }

  private save(settings: Settings) {
    mkdirSync(dirname(this.file), { recursive: true });
    writeJsonFile(this.file, settings);
  }
}

const notHeld = () => new ChangedItemError("it isn't held back for its name any more");

export const isText = (file: SharedFile) => {
  const bytes = Buffer.from(file.data, "base64");
  return !bytes.includes(0) && Buffer.from(bytes.toString("utf8")).equals(bytes);
};

const isHookConfig = (file: SharedFile) => file.path.endsWith(`/${HOOK_CONFIG}`);

function waitingOf(now: Item | undefined, approved: Item | undefined, left: SharedFiles["left"]) {
  if (now && !approved) return "new" as const;
  // One that can't be read now isn't one the user took away.
  if (!now)
    return approved?.files.some((f) => left.some((l) => f.path === l.path || f.path.startsWith(`${l.path}/`)))
      ? undefined
      : "removed";
  return hashOf(now) !== hashOf(approved) ? ("changed" as const) : undefined;
}
