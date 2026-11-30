import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, statSync, unwatchFile, watchFile, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { hashPassword, PasswordHash, verifyPassword } from "./password";

/**
 * `<config>/auth.json`: the password hash, the secret that signs session cookies, and
 * `setupPending` from when first run set the password until its Start.
 */
const AuthFile = z.object({
  password: PasswordHash.optional(),
  secret: z.string().optional(),
  setupPending: z.literal(true).optional(),
});
type AuthFile = z.infer<typeof AuthFile>;

export const authPath = (configDir: string) => join(configDir, "auth.json");

function read(configDir: string): AuthFile {
  try {
    return AuthFile.parse(JSON.parse(readFileSync(authPath(configDir), "utf8")));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}

function write(configDir: string, file: AuthFile) {
  const path = authPath(configDir);
  mkdirSync(configDir, { recursive: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600); // `mode` only applies when the file is created.
}

const newSecret = () => randomBytes(32).toString("base64url");

/** What changes when the file does: `set-password` rewrites it in place, and two hashes are the same length. */
function stampOf(configDir: string): string | undefined {
  try {
    const s = statSync(authPath(configDir), { bigint: true });
    return `${s.ino}:${s.mtimeNs}:${s.size}`;
  } catch {
    return undefined;
  }
}

/**
 * The running server's auth: the password (none before first run sets it) and the cookie secret,
 * generated on first start. Changing the password makes a new secret, which logs out every browser.
 * The file is read again whenever it changes, so `npm run set-password` takes effect without a restart;
 * one that's gone or can't be read leaves what was last read.
 */
export class Auth {
  private last: AuthFile;
  private stamp: string | undefined;
  /** The secret `watch` last told about, or this server set itself. */
  private known: string | undefined;
  constructor(private readonly configDir: string) {
    // Stamped first, so a write between the two is seen as a change.
    this.stamp = stampOf(configDir);
    this.last = read(configDir);
    if (!this.last.secret) this.save({ ...this.last, secret: newSecret() });
    this.known = this.last.secret;
  }

  /**
   * Calls `onNewSecret` when the file gets a new secret from outside this server (`npm run set-password`),
   * so what doesn't make requests, such as open sockets, can end too. Polls the file; returns the stop.
   */
  watch(onNewSecret: () => void, { interval }: { interval?: number } = {}): () => void {
    const path = authPath(this.configDir);
    const changed = () => {
      if (this.secret === this.known) return;
      this.known = this.secret;
      onNewSecret();
    };
    watchFile(path, { persistent: false, ...(interval && { interval }) }, changed);
    return () => unwatchFile(path, changed);
  }

  private get file(): AuthFile {
    const stamp = stampOf(this.configDir);
    if (stamp && stamp !== this.stamp) {
      this.stamp = stamp;
      try {
        const file = read(this.configDir);
        if (!file.secret) throw new Error("it has no secret");
        this.last = file;
      } catch (e) {
        console.error(`Couldn't use ${authPath(this.configDir)}, keeping the password it had:`, e);
      }
    }
    return this.last;
  }

  get secret(): string {
    return this.file.secret as string;
  }

  hasPassword(): boolean {
    return this.file.password !== undefined;
  }

  /** First run isn't over: no password yet, or one set by first run before its Start. */
  firstRun(): boolean {
    const { password, setupPending } = this.file;
    return !password || setupPending === true;
  }

  /** False while there's no password. */
  async check(password: string): Promise<boolean> {
    const hash = this.file.password;
    return hash !== undefined && verifyPassword(password, hash);
  }

  /** Sets a new password and secret. `setupPending` marks first run as still going. */
  async setPassword(password: string, { setupPending = false } = {}) {
    const hash = await hashPassword(password);
    this.save({ password: hash, secret: newSecret(), ...(setupPending && { setupPending }) });
  }

  /** First run's Start. */
  finishSetup() {
    const { setupPending: _, ...rest } = this.file;
    this.save(rest);
  }

  private save(file: AuthFile) {
    write(this.configDir, file);
    this.last = file;
    this.stamp = stampOf(this.configDir);
    this.known = file.secret;
  }
}
