import { randomBytes } from "node:crypto";

const LASTS_MS = 15 * 60_000;

/** The one-time codes that can still pair a client, each for one machine. Kept in memory only, so a restart ends them. */
export class PairingCodes {
  private readonly codes = new Map<string, { name: string; expires: number }>();

  constructor(private readonly now: () => number) {}

  /** A new code for the machine `name`, in place of its earlier one. */
  add(name: string) {
    for (const [secret, code] of this.codes)
      if (code.name === name || code.expires <= this.now()) this.codes.delete(secret);
    const secret = randomBytes(24).toString("base64url");
    const expires = this.now() + LASTS_MS;
    this.codes.set(secret, { name, expires });
    return { secret, expires };
  }

  /** The machine the code is for, if it can still be used. */
  nameFor(secret: string): string | undefined {
    const code = this.codes.get(secret);
    return code && code.expires > this.now() ? code.name : undefined;
  }

  use(secret: string) {
    this.codes.delete(secret);
  }

  dropFor(name: string) {
    for (const [secret, code] of this.codes) if (code.name === name) this.codes.delete(secret);
  }
}
