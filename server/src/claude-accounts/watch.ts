import type { ClaudeAccount, ClaudeAccountList } from "@meatspace/shared";

/**
 * Notices the live account of a host changing, however it did (a switch here, or a login in some shell), by
 * looking at it now and then and around a switch. Looking also saves the live login there.
 */
export class AccountWatch {
  private readonly live = new Map<string, string>();
  private readonly changed = new Map<string, number>();
  private readonly found = new Map<string, ClaudeAccountList>();

  constructor(
    private readonly list: (host: string) => Promise<ClaudeAccountList>,
    private readonly onChange: (host: string) => void,
    private readonly now = Date.now,
  ) {}

  async look(host: string): Promise<ClaudeAccountList> {
    const found = await this.list(host);
    this.found.set(host, found);
    const id = found.accounts.find((account) => account.live)?.id;
    // Logged out for now: what it was is what the next one is held against.
    if (!id) return found;
    const was = this.live.get(host);
    this.live.set(host, id);
    if (found.renewed || (was !== undefined && was !== id)) this.isAnother(host);
    return found;
  }

  /** The account the host was on at the last look. */
  liveAccount(host: string): ClaudeAccount | undefined {
    return this.found.get(host)?.accounts.find((account) => account.live);
  }

  /** The host's account changed, as something else noticed. */
  isAnother(host: string) {
    this.changed.set(host, this.now());
    this.onChange(host);
  }

  /** When the host's account last changed, if it has while this has run. */
  changedAt(host: string): number | undefined {
    return this.changed.get(host);
  }
}
