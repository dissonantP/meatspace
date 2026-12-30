import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  HOOK_CONFIG,
  HookCheck,
  hookConfig,
  hookFolders,
  itemOf,
  LINK_PATH,
  LinkItemFiles,
  LinkOffer,
  type LinkOfferItem,
  notShared,
  runsCode,
  SHARED_LIMITS,
  type SharedFile,
  type SharedItemContent,
  type SharedType,
  SharedTypeId,
  type TakenItem,
  type Taking as TakingInfo,
} from "@meatspace/shared";
import { z } from "zod";
import type { ClaudeAccounts } from "../claude-accounts/accounts";
import { checkHooks } from "../client/hook-check";
import { applyShared, asWritten, forgetPaths } from "../client/shared-instructions";
import { sharedFiles } from "../instructions/shared-set";
import { ChangedItemError, hashOf, type Item, isText, items, type Sharing } from "../instructions/sharing";
import { writeJsonFile } from "../json-file";
import { AnswerError } from "../machines/link";
import { LentLogin } from "../machines/login-api";
import { HOST_KEY, LinkedError, type Links } from "./links";
import { isOf, type Offering } from "./offering";
import type { Channel } from "./others";
import type { LinkRecord } from "./store";

/** How often what's offered is read again. */
const EVERY_MS = 30_000;
/** One read this recently isn't read again for the page that asks. */
const FRESH_MS = 4000;
/** An item's files, in base64. */
const ITEM = { bytes: 10 * 1024 * 1024, ms: 60_000 };

/** What the other end answers with its login, or why it has none to give. */
export const LentAnswer = z.union([z.object({ login: LentLogin }), z.object({ not: z.string().max(40) })]);

const Record_ = z.object({
  link: z.string(),
  type: SharedTypeId,
  name: z.string(),
  /** Of the source's files the user approved, or that needed no approval; kept beside this, and applied. */
  hash: z.string().optional(),
  /** Of the item here once that was applied: another means it was changed here. */
  local: z.string().optional(),
  /** Of what the source has now; `gone` once it has no such item. */
  offered: z.string().optional(),
  gone: z.boolean().optional(),
  /** The source doesn't offer it any more: it stays as it is. */
  unoffered: z.boolean().optional(),
  /** Changed here since, so it's this Meatspace's own. */
  edited: z.boolean().optional(),
  problem: z.string().optional(),
});
type Taken = z.infer<typeof Record_>;

const State = z.object({
  items: z.record(z.string(), Record_).default({}),
  /** The link whose Claude login this machine is to use, and the one whose it has now. */
  account: z.string().optional(),
  borrowed: z.string().optional(),
  hooks: z.array(HookCheck).default([]),
});
type State = z.infer<typeof State>;

type Offered = { items: LinkOfferItem[]; lends: boolean; error?: string };

export type TakingOptions = {
  claudeDir: string;
  configDir: string;
  links: Links;
  /** Asks the other end of the link, while it's connected. */
  channel: (link: LinkRecord) => Channel | undefined;
  /** Which types wait for review: the same choice as for what's sent to machines. */
  sharing: Pick<Sharing, "reviewed">;
  offering: () => Pick<Offering, "own">;
  accounts: () => Pick<ClaudeAccounts, "borrow" | "giveBack">;
  /** The login here is another account's than before, or a newer one. */
  onAccount: (switched: boolean) => void;
  /** What the client on this machine lets another Meatspace set here. */
  client?: () => TakingInfo["client"];
  everyMs?: number;
  onHold?: boolean;
};

const NO_LOGIN: Record<string, string> = {
  "logged-out": "it isn't logged in there",
  "ran-out": "its login there ran out",
  organization: "its login there can act for an organisation, so it isn't lent",
  unsupported: "not supported on macOS",
  unsaved: "the login here can't be saved, so it isn't replaced",
  "api-key": "this machine uses an API key, and stays on it",
  failed: "it couldn't be used here",
};

const waitingOf = ({ edited, unoffered, gone, offered, hash }: Taken) => {
  if (edited || unoffered) return undefined;
  if (gone) return hash ? ("removed" as const) : undefined;
  if (offered === undefined || offered === hash) return undefined;
  return hash ? ("changed" as const) : ("new" as const);
};

/**
 * What this Meatspace takes from the ones linked to it: the items the user picked, each following its source until it's
 * changed here, and another's Claude login. What comes is another machine's word: an item's files must all be that
 * item's, they wait for review as what's sent to machines does, and what writes them is the client's applier, which
 * trusts nothing it's sent (client/shared-instructions.ts).
 */
export class Taking {
  private readonly file: string;
  private readonly dir: string;
  private readonly offers = new Map<string, Offered>();
  private readonly accountErrors = new Map<string, string>();
  /** New ones that differ from what's here, by what was compared, so they aren't read again each time. */
  private readonly conflicts = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private readAt = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly opts: TakingOptions) {
    this.file = join(opts.configDir, "taking.json");
    this.dir = join(opts.configDir, "taking");
    const forget = (link: LinkRecord) => this.later(() => this.forget(link.id));
    opts.links.on("removed", forget);
    opts.links.on("approved", (link) => link.changed !== HOST_KEY && forget(link));
    opts.links.on("change", () => this.later(() => this.read()));
  }

  start() {
    if (this.opts.onHold) return;
    const look = () => this.later(() => this.read());
    this.timer = setInterval(look, this.opts.everyMs ?? EVERY_MS);
    this.timer.unref();
    look();
  }

  stop() {
    clearInterval(this.timer);
  }

  /** The items that follow a source, which this one doesn't offer on. */
  followed(): Set<string> {
    const all = Object.entries(this.state().items);
    return new Set(all.filter(([, r]) => !r.edited && r.hash).map(([id]) => id));
  }

  /** What waits for the user's review. */
  waiting() {
    const all = Object.entries(this.state().items).flatMap(([id, r]) => {
      const waiting = waitingOf(r);
      const link = this.opts.links.get(r.link)?.name;
      return waiting && link ? [{ id, type: r.type, name: r.name, waiting, hash: r.offered ?? "gone", link }] : [];
    });
    // Read only where something new waits, which may be in the way of the user's own.
    const here = all.some((w) => w.waiting === "new") ? items(sharedFiles(this.opts.claudeDir).files) : undefined;
    return all.map((w) => ({ ...w, ...(w.waiting === "new" && here?.has(w.id) && { replaces: true }) }));
  }

  /** Reads what's offered and brings what follows it up to date. */
  refresh(): Promise<void> {
    return this.serial(() => this.read());
  }

  async info(): Promise<TakingInfo> {
    // The other ends aren't waited for: what they say shows at the next read.
    if (Date.now() - this.readAt > FRESH_MS) this.later(() => this.read());
    const state = this.state();
    const links = this.opts.links.all();
    const here = items(sharedFiles(this.opts.claudeDir).files);
    const nameOf = (id: string) => links.find((l) => l.id === id)?.name;
    const client = this.opts.client?.();
    return {
      links: links
        .map((link) => {
          const offered = this.offers.get(link.id);
          const listed = new Map<string, TakenItem>();
          for (const { id, type, name, gone } of offered?.items ?? []) {
            if (gone) continue;
            const other = state.items[id];
            const from = other && other.link !== link.id ? nameOf(other.link) : undefined;
            listed.set(id, { id, type, name, state: "offered", ...(from && { from }) });
          }
          for (const [id, r] of Object.entries(state.items)) {
            if (r.link !== link.id) continue;
            const waiting = waitingOf(r);
            listed.set(id, {
              id,
              type: r.type,
              name: r.name,
              state: r.edited ? "yours" : r.unoffered ? "kept" : waiting ? "waiting" : "following",
              ...(waiting && { waiting }),
              ...(waiting === "new" && here.has(id) && { replaces: true }),
              ...(r.problem && { problem: r.problem }),
            });
          }
          const accountError = this.accountErrors.get(link.id);
          return {
            id: link.id,
            name: link.name,
            reachable: !!this.opts.channel(link),
            ...(offered?.error && { error: offered.error }),
            lends: offered?.lends ?? false,
            account: state.account === link.id,
            ...(accountError && { accountError }),
            items: [...listed.values()].sort((a, b) => a.name.localeCompare(b.name)),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
      reviewed: Object.fromEntries(SharedTypeId.options.map((t) => [t, this.opts.sharing.reviewed(t)])),
      own: this.opts.offering().own(),
      ...(client && { client }),
    };
  }

  /** The user picks items of a link's, also again one that was changed here. */
  take(linkId: string, ...ids: string[]): Promise<void> {
    return this.serial(async () => {
      this.opts.links.must(linkId);
      await this.read();
      const offers = ids.map((id) => {
        const offer = this.offers.get(linkId)?.items.find((i) => i.id === id && !i.gone);
        if (!offer?.hash) throw new LinkedError("it isn't offered there", 404);
        return { ...offer, hash: offer.hash };
      });
      const state = this.state();
      for (const { id, type, name, hash } of offers) {
        this.drop(state, id);
        // A skill and a hook by one name are one folder.
        const [kind, ...rest] = id.split(":");
        if (kind === "skills") this.drop(state, `hooks:${rest.join(":")}`);
        if (kind === "hooks") this.drop(state, `skills:${rest.join(":")}`);
        state.items[id] = { link: linkId, type, name, offered: hash };
      }
      this.save(state);
      await this.follow();
    });
  }

  /** Stops taking it: what's here stays, as this Meatspace's own. */
  leave(id: string): Promise<void> {
    return this.serial(async () => {
      const state = this.state();
      this.drop(state, id);
      this.save(state);
    });
  }

  /** What waits, as it would be written here against what's here now. */
  async content(id: string): Promise<SharedItemContent> {
    const record = this.state().items[id];
    if (!record) throw new ChangedItemError(`${id} isn't being taken`);
    const files = record.gone ? [] : await this.fetch(record.link, id);
    const here = this.here(id);
    const { theirs, why } = written(record.type, files);
    const paths = [...new Set([...theirs.keys(), ...(here?.files.map((f) => f.path) ?? [])])].sort();
    const config = [...theirs].find(([path]) => path.endsWith(`/${HOOK_CONFIG}`))?.[1];
    const hook = record.type === "hooks" && config ? hookConfig(config.data.toString("utf8")) : undefined;
    return {
      id,
      hash: record.gone ? "gone" : hashOf(itemFrom(id, record, files)),
      files: paths.map((path) => {
        const now = theirs.get(path);
        const mine = here?.files.find((f) => f.path === path);
        return {
          path,
          ...(now && { now: now.data.toString("utf8") }),
          ...(mine && { approved: Buffer.from(mine.data, "base64").toString("utf8") }),
          ...(now?.executable && { executable: true }),
        };
      }),
      ...(hook && "handlers" in hook && { events: [...new Set(hook.handlers.map((h) => h.event))] }),
      ...(why && { why }),
    };
  }

  /** Approves the item as the user saw it, by its `hash`, and applies exactly that. */
  approve(id: string, hash: string): Promise<void> {
    return this.serial(async () => {
      this.lookForEdits();
      const state = this.state();
      const record = state.items[id];
      if (!record || !waitingOf(record)) throw new ChangedItemError(`nothing of ${id} waits for review`);
      if (record.gone) {
        if (hash !== "gone") throw new ChangedItemError("it has changed since you looked: look again");
        rmSync(this.cache(id), { force: true });
        delete state.items[id];
        this.save(state);
        return this.apply();
      }
      const files = await this.fetch(record.link, id);
      if (hashOf(itemFrom(id, record, files)) !== hash)
        throw new ChangedItemError("it has changed since you looked: look again");
      const { why } = written(record.type, files);
      if (why) throw new ChangedItemError(`it won't be taken: ${why}`);
      this.accept(state, id, files);
      this.setAside(id, new Set(files.map((f) => f.path)));
      await this.apply(new Set([id]), new Set(files.map((f) => f.path)));
    });
  }

  /** What's here of the item and isn't in what was approved goes, as the review showed, with a copy kept. */
  private setAside(id: string, approved: ReadonlySet<string>) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    for (const file of this.here(id)?.files ?? []) {
      if (approved.has(file.path)) continue;
      const copy = join(this.dir, "replaced", stamp, file.path);
      mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
      writeFileSync(copy, Buffer.from(file.data, "base64"), { mode: 0o600 });
      rmSync(join(this.opts.claudeDir, file.path), { force: true });
    }
  }

  /** Has this machine use the link's Claude login, or its own again. */
  useAccount(link: string | null): Promise<void> {
    return this.serial(async () => {
      if (link !== null) this.opts.links.must(link);
      const state = this.state();
      this.accountErrors.clear();
      state.account = link ?? undefined;
      this.save(state);
      await this.borrow();
    });
  }

  private async read() {
    this.readAt = Date.now();
    await Promise.all(this.opts.links.all().map((link) => this.readOffer(link)));
    await this.follow();
    await this.borrow();
  }

  private async readOffer(link: LinkRecord) {
    const ask = this.opts.channel(link);
    const before = this.offers.get(link.id);
    if (!ask) return void this.offers.delete(link.id);
    try {
      const offer = await ask(`${LINK_PATH}/share`, LinkOffer);
      // Its type decides whether it waits for review, so it has to be the one its id names.
      const listed = offer.items.filter((i) => i.id.startsWith(`${i.type}:`));
      this.offers.set(link.id, { items: listed, lends: offer.account });
    } catch (e) {
      // A release from before has no such route.
      const error = e instanceof AnswerError && e.status === 404 ? "update needed there" : (e as Error).message;
      this.offers.set(link.id, { items: before?.items ?? [], lends: false, error: error.slice(0, 300) });
    }
  }

  /** Notes what the sources have now, takes what needs no review, and has the applier make it so. */
  private async follow() {
    this.lookForEdits();
    const state = this.state();
    const changed = new Set<string>();
    /** What's here already just as it would be written, which is then looked after like the rest. */
    const same = new Set<string>();
    for (const [id, record] of Object.entries(state.items)) {
      const offered = this.offers.get(record.link);
      if (!offered || offered.error) continue;
      const offer = offered.items.find((i) => i.id === id);
      record.unoffered = offer ? undefined : true;
      if (!offer) continue;
      record.gone = offer.gone || undefined;
      record.offered = offer.hash;
      // Gone before it was ever here.
      if (record.gone && !record.hash) delete state.items[id];
      const waiting = waitingOf(record);
      if (!waiting || this.opts.sharing.reviewed(record.type)) continue;
      if (waiting === "removed") {
        rmSync(this.cache(id), { force: true });
        delete state.items[id];
        continue;
      }
      const compared = `${record.link} ${record.offered} ${hashOf(this.here(id))}`;
      if (waiting === "new" && this.conflicts.get(id) === compared) continue;
      try {
        const files = await this.fetch(record.link, id);
        // Something of this one's own by that name is replaced only when the user has seen it.
        if (waiting === "new") {
          if (this.differs(id, files)) {
            this.conflicts.set(id, compared);
            continue;
          }
          // Not one that's there and isn't read, which would be written over unseen.
          if (this.here(id)) for (const file of files) same.add(file.path);
        }
        this.accept(state, id, files);
        changed.add(id);
      } catch (e) {
        record.problem = (e as Error).message.slice(0, 300);
      }
    }
    this.save(state);
    await this.apply(changed, same);
  }

  /** One that was changed here since it was applied is this Meatspace's own from then on. */
  private lookForEdits(but: ReadonlySet<string> = new Set()) {
    const state = this.state();
    if (!Object.values(state.items).some((r) => !r.edited && r.local !== undefined)) return;
    const { files, left } = sharedFiles(this.opts.claudeDir);
    const here = items(files);
    let found = false;
    for (const [id, record] of Object.entries(state.items)) {
      if (record.edited || record.local === undefined || but.has(id) || hashOf(here.get(id)) === record.local) continue;
      // One that can't be read, or is past what's read, says nothing about having been changed.
      if (left.some((l) => isOf(id, l.path))) continue;
      found = true;
      record.edited = true;
      forgetPaths(
        this.dir,
        this.cached(id).map((f) => f.path),
      );
      rmSync(this.cache(id), { force: true });
    }
    if (found) this.save(state);
  }

  /** Writes what follows a source into the Claude folder. `changed`: the items that are new or other in it. */
  private async apply(changed: ReadonlySet<string> = new Set(), replace?: ReadonlySet<string>) {
    // Changed while the other end was being read: those are this one's own before anything is written over them.
    this.lookForEdits(changed);
    const state = this.state();
    const files = Object.entries(state.items).flatMap(([id, r]) => (r.hash && !r.edited ? this.cached(id) : []));
    if (!files.length && !existsSync(this.dir)) return;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const set = { files, machine: "" };
    const at = { claudeDir: this.opts.claudeDir, dir: this.dir, code: true, follow: true };
    const result = applyShared(set, { ...at, ...(replace && { replace }) });
    // As it is now, for every one followed, and kept before anything is waited for: what was in the way of one may be
    // gone, and what's written here mustn't read as changed by the user.
    const here = items(sharedFiles(this.opts.claudeDir).files);
    for (const [id, record] of Object.entries(state.items))
      if (record.hash && !record.edited) record.local = hashOf(here.get(id));
    this.save(state);
    if (changed.size) state.hooks = await checkHooks(this.opts.claudeDir, this.dir, set, result);
    const hooks = hookFolders(files.map((f) => f.path));
    const said = [
      ...result.left,
      ...result.kept.map((k) => ({ path: k.path, why: "the one here is kept" })),
      ...state.hooks.flatMap((h) => (h.broken ? [{ path: `skills/${h.name}/`, why: h.broken }] : [])),
    ];
    for (const [id, record] of Object.entries(state.items)) {
      if (!record.hash || record.edited) continue;
      record.problem = said.find(
        (s) => itemOf(s.path, hooks).id === id || this.cached(id).some((f) => f.path.startsWith(s.path)),
      )?.why;
    }
    this.save(state);
  }

  private accept(state: State, id: string, files: SharedFile[]) {
    const record = state.items[id] as Taken;
    record.hash = hashOf(itemFrom(id, record, files));
    record.offered = record.hash;
    mkdirSync(join(this.dir, "items"), { recursive: true, mode: 0o700 });
    writeJsonFile(this.cache(id), { files });
    this.save(state);
  }

  /** Whether there's something here by that name that isn't what would be written. */
  private differs(id: string, files: SharedFile[]): boolean {
    const here = this.here(id);
    if (!here) return false;
    const theirs = [...written(here.type, files).theirs].map(([path, f]) => `${path} ${f.data.toString("base64")}`);
    const mine = here.files.map((f) => `${f.path} ${f.data}`);
    return JSON.stringify(theirs.sort()) !== JSON.stringify(mine.sort());
  }

  private here(id: string): Item | undefined {
    return items(sharedFiles(this.opts.claudeDir).files).get(id);
  }

  /** The item's files at its source, refused unless every one is that item's: a skill can't bring a hook along. */
  private async fetch(linkId: string, id: string): Promise<SharedFile[]> {
    const ask = this.opts.channel(this.opts.links.must(linkId));
    if (!ask) throw new LinkedError("it can't be reached just now", 409);
    const body = JSON.stringify({ id });
    const init = { method: "POST", headers: { "content-type": "application/json" }, body };
    const { files } = await ask(`${LINK_PATH}/share/item`, LinkItemFiles, init, ITEM);
    const hooks = hookFolders(files.map((f) => f.path));
    const size = files.reduce((n, f) => n + f.data.length, 0);
    if (size > (SHARED_LIMITS.total * 4) / 3) throw new LinkedError("it's too big");
    if (!files.length || files.some((f) => itemOf(f.path, hooks).id !== id || f.path.split("/").includes("..")))
      throw new LinkedError("what came isn't that item");
    // Of two by one path, one would be shown and the other written. In whatever case: some disks ignore it.
    if (new Set(files.map((f) => f.path.toLowerCase())).size !== files.length)
      throw new LinkedError("what came has two files by one name");
    return files;
  }

  private drop(state: State, id: string) {
    if (!state.items[id]) return;
    forgetPaths(
      this.dir,
      this.cached(id).map((f) => f.path),
    );
    rmSync(this.cache(id), { force: true });
    delete state.items[id];
  }

  /** A link that's gone: what was taken over it stays, as this Meatspace's own. */
  private async forget(link: string) {
    const state = this.state();
    for (const [id, record] of Object.entries(state.items)) if (record.link === link) this.drop(state, id);
    if (state.account === link) state.account = undefined;
    this.offers.delete(link);
    this.save(state);
    await this.borrow();
  }

  private async borrow() {
    let state = this.state();
    // Only a login this took, as the client on this machine may have borrowed one of its own: and not another link's
    // than the one now picked.
    if (state.borrowed !== undefined && state.borrowed !== state.account) {
      const did = await this.opts.accounts().giveBack();
      state = { ...this.state(), borrowed: undefined };
      this.save(state);
      if (did === "gave-back") this.opts.onAccount(true);
    }
    const link = state.account === undefined ? undefined : this.opts.links.get(state.account);
    const usable = !!link && this.opts.links.live(link);
    if (!usable) {
      if (state.borrowed === undefined) return;
      const did = await this.opts.accounts().giveBack();
      this.save({ ...this.state(), borrowed: undefined });
      if (did === "gave-back") this.opts.onAccount(true);
      return;
    }
    const ask = this.opts.channel(link);
    // Out of reach, the login taken before goes on until it runs out.
    if (!ask) return;
    // Nothing of a failure is logged or kept: it could quote the login.
    try {
      const answer = await ask(`${LINK_PATH}/share/login`, LentAnswer, { method: "POST" });
      if ("not" in answer)
        return void this.accountErrors.set(
          link.id,
          (Object.hasOwn(NO_LOGIN, answer.not) && NO_LOGIN[answer.not]) || "it has none to give",
        );
      const did = await this.opts.accounts().borrow(answer.login, () => this.state().account === link.id);
      if (did === "switched" || did === "renewed" || did === "same") {
        this.accountErrors.delete(link.id);
        if (!state.borrowed) this.save({ ...this.state(), borrowed: link.id });
        if (did !== "same") this.opts.onAccount(did === "switched");
      } else this.accountErrors.set(link.id, NO_LOGIN[did] ?? "it couldn't be used here");
    } catch (e) {
      const refused = e instanceof AnswerError && e.status === 403;
      this.accountErrors.set(link.id, refused ? "it doesn't lend it to this one" : "it couldn't be read");
    }
  }

  private cache(id: string) {
    return join(this.dir, "items", `${createHash("sha256").update(id).digest("hex")}.json`);
  }

  private cached(id: string): SharedFile[] {
    const file = this.cache(id);
    return existsSync(file) ? LinkItemFiles.parse(JSON.parse(readFileSync(file, "utf8"))).files : [];
  }

  /** One thing at a time changes what's taken. */
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private later(run: () => Promise<unknown>) {
    if (this.opts.onHold) return;
    void this.serial(run).catch((e) => console.error("taking from a linked Meatspace:", (e as Error).message));
  }

  private state(): State {
    return State.parse(existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {});
  }

  private save(state: State) {
    writeJsonFile(this.file, state);
  }
}

/** An item's files as they'd be written here, and why one of them wouldn't be. */
function written(type: SharedType, files: SharedFile[]) {
  const hooks = hookFolders(files.map((f) => f.path));
  let why: string | undefined;
  const theirs = new Map(
    files.map((file) => {
      const data = Buffer.from(file.data, "base64");
      const out = asWritten(file.path, data, hooks.has(file.path.split("/").slice(0, 2).join("/")));
      const refused = notShared(file.path, hooks) ?? ("why" in out ? out.why : undefined);
      if (refused) why = `${file.path}: ${refused}`;
      return [file.path, { data: "data" in out ? out.data : data, executable: file.executable }];
    }),
  );
  if (!why && runsCode(type) && files.some((f) => !isText(f))) why = "a file of it isn't text";
  return { theirs, why };
}

const itemFrom = (id: string, { type, name }: { type: SharedType; name: string }, files: SharedFile[]): Item => ({
  id,
  type,
  name,
  files,
});
