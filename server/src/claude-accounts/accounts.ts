import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeAccount, ClaudeAccountList } from "@meatspace/shared";
import { AccountError, isObject, readObject, writeObject } from "./files";
import { withLocks } from "./locks";
import type { ClaudePaths } from "./paths";

// Claude's subscription logins on this machine: the live one, and the ones saved in the store. A login is two
// things in Claude's files: `claudeAiOauth` in `.credentials.json` (the tokens) and `oauthAccount` in
// `.claude.json` (whose they are). Switching replaces just those two. Nothing here logs out or revokes, and no
// token leaves it.

/** A login as the store keeps it. */
type Login = { claudeAiOauth: Record<string, unknown>; oauthAccount: Record<string, unknown> };

/** What the live files hold. */
type Live = { credentials: Record<string, unknown>; json: Record<string, unknown>; login?: Login };

/** A folder a login is being added in, in the store. */
const PENDING = "pending-";
/** An unfinished one this old was given up. */
const PENDING_MS = 3600_000;
const SLOT = /^([0-9a-f]{32})\.json$/;

const str = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** The id of the account `oauthAccount` names, if it names one. */
function idOf(account: Record<string, unknown>): string | undefined {
  const [who, org] = [str(account.accountUuid), str(account.organizationUuid)];
  return who && org ? createHash("sha256").update(`${who} ${org}`).digest("hex").slice(0, 32) : undefined;
}

/** Whether the tokens don't say they're another's than `account`. */
const agrees = (tokens: Record<string, unknown>, account: Record<string, unknown>) =>
  (["accountUuid", "organizationUuid"] as const).every((key) => !str(tokens[key]) || tokens[key] === account[key]);

/** A subscription's login (not an API key's or the Console's). */
const isSubscription = (tokens: unknown): tokens is Record<string, unknown> =>
  isObject(tokens) && !!str(tokens.accessToken) && !!str(tokens.refreshToken) && !!str(tokens.subscriptionType);

export class ClaudeAccounts {
  constructor(
    private readonly paths: ClaudePaths,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  private get unsupported(): string | undefined {
    return this.platform === "darwin" ? "Not supported on macOS" : undefined;
  }

  /** The saved logins, the live one saved first. */
  async list(): Promise<ClaudeAccountList> {
    if (this.unsupported) return { unsupported: this.unsupported, accounts: [] };
    const { live, renewed } = await this.locked(() => {
      const live = this.save();
      return { live, renewed: this.collect(live) };
    });
    const accounts = this.slots().flatMap((id) => {
      const login = this.read(id);
      return login ? [described(id, login, id === live)] : [];
    });
    accounts.sort((a, b) => a.email.localeCompare(b.email) || a.id.localeCompare(b.id));
    return { accounts, ...(renewed && { renewed }) };
  }

  /** Saves the live login and says whose it is (its id), for noticing a change. */
  async live(): Promise<string | undefined> {
    if (this.unsupported) return undefined;
    return this.locked(() => this.save());
  }

  /** Makes the saved login `id` the live one. */
  async switch(id: string): Promise<void> {
    this.supported();
    await this.locked(() => {
      const saved = this.save();
      // Read after saving, which renews this one if it's the live one.
      const to = this.read(id);
      if (!to) throw new AccountError("there's no such account saved");
      // What would be lost for good.
      if (!saved && this.current().credentials.claudeAiOauth !== undefined)
        throw new AccountError("the current login can't be saved, so it isn't replaced");
      this.use(to);
    });
  }

  /** Deletes a saved login that isn't the live one. */
  async remove(id: string): Promise<void> {
    this.supported();
    await this.locked(() => {
      if (this.save() === id) throw new AccountError("that account is the one in use: switch to another first");
      if (!this.slots().includes(id)) throw new AccountError("there's no such account saved");
      rmSync(this.slot(id));
    });
  }

  /** A folder for Claude's own login to log in to, away from the live one. */
  startAdd(): string {
    this.supported();
    this.ensureStore();
    return mkdtempSync(join(this.paths.store, PENDING));
  }

  /** Puts `login` in Claude's files, everything else there kept. */
  private use(login: Login) {
    const { credentials, json } = this.current();
    writeObject(this.paths.credentials, { ...credentials, claudeAiOauth: login.claudeAiOauth });
    writeObject(this.paths.claudeJson, { ...json, oauthAccount: login.oauthAccount });
  }

  private supported() {
    if (this.unsupported) throw new AccountError(this.unsupported);
  }

  /** `run` with Claude's refresh and `.claude.json` locks held. */
  private locked<T>(run: () => T): Promise<T> {
    mkdirSync(this.paths.claudeDir, { recursive: true, mode: 0o700 });
    const { claudeDir, claudeJson } = this.paths;
    return withLocks([join(claudeDir, ".oauth_refresh.lock"), `${claudeDir}.lock`, `${claudeJson}.lock`], run);
  }

  /** Makes the store if it's not there, and refuses one that isn't the user's own. */
  private ensureStore() {
    mkdirSync(this.paths.store, { recursive: true, mode: 0o700 });
    const stat = lstatSync(this.paths.store);
    if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid()))
      throw new AccountError(`${this.paths.store} has to be a folder of yours that no one else can open`);
  }

  private slot(id: string) {
    return join(this.paths.store, `${id}.json`);
  }

  private slots(): string[] {
    try {
      return readdirSync(this.paths.store).flatMap((name) => SLOT.exec(name)?.[1] ?? []);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new AccountError(`${this.paths.store} can't be read`);
    }
  }

  private read(id: string): Login | undefined {
    if (!this.slots().includes(id)) return undefined;
    const { claudeAiOauth, oauthAccount } = readObject(this.slot(id)) ?? {};
    return isObject(claudeAiOauth) && isObject(oauthAccount) ? { claudeAiOauth, oauthAccount } : undefined;
  }

  private current(): Live {
    const credentials = readObject(this.paths.credentials) ?? {};
    const json = readObject(this.paths.claudeJson) ?? {};
    const { claudeAiOauth } = credentials;
    const { oauthAccount } = json;
    const whole = isSubscription(claudeAiOauth) && isObject(oauthAccount) && idOf(oauthAccount);
    return { credentials, json, ...(whole && { login: { claudeAiOauth, oauthAccount } }) };
  }

  /**
   * Saves the live login in its slot, and returns its id. If `.claude.json` names another account than the
   * tokens are of (an agent that had only just started writes the one before back), the saved name is put back.
   */
  private save(): string | undefined {
    const { credentials, json, login } = this.current();
    const tokens = credentials.claudeAiOauth;
    if (!isSubscription(tokens)) return undefined;
    const named = login && idOf(login.oauthAccount);
    // Whose these tokens already are.
    for (const id of this.slots()) {
      const saved = this.read(id);
      if (!saved || id === named) continue;
      const theirs =
        saved.claudeAiOauth.refreshToken === tokens.refreshToken ||
        (!!str(tokens.accountUuid) &&
          !!login &&
          !agrees(tokens, login.oauthAccount) &&
          agrees(tokens, saved.oauthAccount));
      if (!theirs) continue;
      writeObject(this.paths.claudeJson, { ...json, oauthAccount: saved.oauthAccount });
      this.keep(id, { claudeAiOauth: tokens, oauthAccount: saved.oauthAccount });
      return id;
    }
    if (!login || !named || !agrees(tokens, login.oauthAccount)) return undefined;
    this.keep(named, login);
    return named;
  }

  private keep(id: string, login: Login) {
    this.ensureStore();
    const old = this.read(id);
    if (old && JSON.stringify(old) === JSON.stringify(login)) return;
    writeObject(this.slot(id), login);
  }

  /**
   * Takes in the logins finished in their folders, and drops the folders given up. A new login of the live
   * account becomes the live one, else the next save would undo it: says whether one did.
   */
  private collect(live: string | undefined): boolean {
    let renewed = false;
    let names: string[];
    try {
      names = readdirSync(this.paths.store).filter((name) => name.startsWith(PENDING));
    } catch {
      return false;
    }
    for (const name of names) {
      const dir = join(this.paths.store, name);
      const login = finished(dir);
      if (login) {
        const id = idOf(login.oauthAccount) as string;
        if (id === live) {
          this.use(login);
          renewed = true;
        }
        this.keep(id, login);
      } else if (Date.now() - statSync(dir).mtimeMs < PENDING_MS) continue;
      rmSync(dir, { recursive: true, force: true });
    }
    return renewed;
  }
}

/** The login made in `dir`, if it's done: plain files of the user's own, of a subscription. */
function finished(dir: string): Login | undefined {
  const plain = (file: string) => {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    return !!stat?.isFile() && stat.size < 8 * 1024 * 1024 && (!process.getuid || stat.uid === process.getuid());
  };
  const files = [join(dir, ".credentials.json"), join(dir, ".claude.json")] as const;
  if (!files.every(plain)) return undefined;
  try {
    const claudeAiOauth = readObject(files[0])?.claudeAiOauth;
    const oauthAccount = readObject(files[1])?.oauthAccount;
    if (!isSubscription(claudeAiOauth) || !isObject(oauthAccount) || !idOf(oauthAccount)) return undefined;
    return agrees(claudeAiOauth, oauthAccount) ? { claudeAiOauth, oauthAccount } : undefined;
  } catch {
    // Still being written.
    return undefined;
  }
}

/** What the user is told of a saved login: these fields and no others. */
function described(id: string, { claudeAiOauth, oauthAccount }: Login, live: boolean): ClaudeAccount {
  const ends = claudeAiOauth.refreshTokenExpiresAt;
  const organization = str(oauthAccount.organizationName);
  const plan = str(claudeAiOauth.subscriptionType);
  return {
    id,
    email: str(oauthAccount.emailAddress) ?? "unknown",
    ...(organization && { organization }),
    ...(plan && { plan }),
    live,
    ...(typeof ends === "number" && ends > 0 && ends < 8.64e15 && { signInEnds: new Date(ends).toISOString() }),
  };
}
