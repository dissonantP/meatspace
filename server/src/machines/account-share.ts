import { createHash } from "node:crypto";
import { type MachineAccount, type MachineAccounts, NotShared } from "@meatspace/shared";
import type { ClaudeAccounts } from "../claude-accounts/accounts";
import { AccountError } from "../claude-accounts/files";
import { editSettings, loadSettings } from "../settings";
import { type LentLogin, LoginAnswer } from "./login-api";
import type { Machines } from "./machines";

/** Longer than a client waits for Claude's locks. */
const ANSWER = { bytes: 1024, ms: 20_000 };

type Lent = { login: LentLogin } | { not: NonNullable<MachineAccounts["notGiven"]> };

type Sent = {
  /** Said anew at each connection. */
  connected?: boolean;
  did?: LoginAnswer["did"];
  /** Whether the login there is this one's, which a send that failed doesn't change. */
  borrowed?: boolean;
  /** Of the login the machine last got, and of the last one its waiting turns ran again with. */
  token?: string;
  tried?: string;
  /** The send under way, which the next one waits for. */
  sending?: Promise<void>;
};

const isShared = (did?: LoginAnswer["did"]) => did === "switched" || did === "renewed" || did === "same";

/** As a client says it: "darwin 24.1.0 arm64". */
const isMac = (platform = "") => platform.startsWith("darwin");

export type AccountShareOptions = {
  machines: Machines;
  configDir: string;
  /** This machine's accounts. */
  accounts: () => Pick<ClaudeAccounts, "lend">;
  /** Has Claude here renew its login if that ran out. */
  renew: () => Promise<unknown>;
  /** The machine's account is another. */
  onChange: (name: string) => void;
  /** Whether turns of Claude wait for a login on the machine, and runs them again. */
  waits: (name: string) => boolean;
  goOn: (name: string) => void;
};

/**
 * Keeps the other machines on the Claude account this one is logged in to: each that lets it gets the login (without
 * what renews it, see ./login-api.ts) when it connects, and whenever `all` is called, which is also what brings one back
 * that went wrong. One the user keeps on its own account is told to go back to it.
 */
export class AccountShare {
  private readonly sent = new Map<string, Sent>();

  constructor(private readonly opts: AccountShareOptions) {
    opts.machines.on("change", this.changed);
  }

  close() {
    this.opts.machines.off("change", this.changed);
  }

  /** Whether the login the machine uses is this one's. */
  borrows(name: string): boolean {
    const { machines } = this.opts;
    return (machines.connected(name) || machines.asleep(name)) && this.sent.get(name)?.borrowed === true;
  }

  /** Resolves once what's being sent to the machine is. */
  async settled(name: string): Promise<void> {
    await this.sent.get(name)?.sending;
  }

  /** Tells every connected machine which login it's to have. */
  async all(): Promise<void> {
    await Promise.all(this.opts.machines.list().map(({ name }) => this.send(name)));
  }

  /** After a switch here: the login switched to may have run out since it was last used. */
  async switched(): Promise<void> {
    if (!this.opts.machines.list().some(({ name }) => this.takes(name) && !this.isOwn(name))) return;
    const lent = await this.lend();
    if (lent && "not" in lent && lent.not === "ran-out") await this.opts.renew().catch(() => undefined);
    await this.all();
  }

  /** Keeps the machine on its own account, or lets it share this one's. */
  async keepOwn(name: string, own: boolean): Promise<void> {
    if (!this.opts.machines.has(name)) throw new AccountError(`there's no machine ${name} with a Meatspace client`);
    editSettings(this.opts.configDir, (raw) => {
      const host = (raw.hosts as Record<string, Record<string, unknown>>)[name];
      if (!host) return;
      if (own) host.ownClaudeAccount = true;
      else delete host.ownClaudeAccount;
    });
    await this.send(name);
  }

  /** A turn on the machine failed for its login: it runs again if a newer one got there meanwhile. */
  loginFailed(name: string) {
    const sent = this.sent.get(name);
    if (sent && this.borrows(name)) this.goOn(name, sent);
  }

  async list(): Promise<MachineAccounts> {
    const hosts = Object.keys(loadSettings(this.opts.configDir).hosts).sort((a, b) => a.localeCompare(b));
    const machines = hosts.map((name): MachineAccount => {
      const own = this.isOwn(name);
      const why = this.why(name);
      return {
        name,
        own,
        shared: !own && this.borrows(name) && isShared(this.sent.get(name)?.did),
        ...(why && { why }),
      };
    });
    if (!machines.some(({ own, why }) => !own && why !== "no-client")) return { machines };
    const lent = await this.lend();
    return { machines, ...(lent && "not" in lent && { notGiven: lent.not }) };
  }

  /** Undefined while it can't be read: Claude may hold its locks for long. */
  private lend(): Promise<Lent | undefined> {
    return this.opts
      .accounts()
      .lend()
      .catch(() => undefined);
  }

  private machine(name: string) {
    return this.opts.machines.list().find((m) => m.name === name);
  }

  private why(name: string): MachineAccount["why"] {
    const machine = this.machine(name);
    if (!machine || machine.needs === "install" || machine.needs === "forget") return "no-client";
    if (isMac(machine.platform)) return "unsupported";
    if (machine.asleep) return "asleep";
    if (!machine.connected) return machine.needs === "update" ? "update" : "offline";
    if (machine.claudeAccounts === undefined) return "update";
    if (!machine.claudeAccounts) return "off";
    return NotShared.safeParse(this.sent.get(name)?.did).data;
  }

  private isOwn(name: string): boolean {
    const host = loadSettings(this.opts.configDir).hosts[name];
    return !!host?.client && host.ownClaudeAccount === true;
  }

  private takes(name: string): boolean {
    const machine = this.machine(name);
    return !!machine?.connected && machine.claudeAccounts === true && !isMac(machine.platform);
  }

  private readonly changed = (name: string) => {
    const sent = this.sent.get(name);
    if (!this.opts.machines.connected(name)) {
      if (sent) sent.connected = false;
      return;
    }
    // The rest of a connection's changes are about other things.
    if (sent?.connected) return;
    if (this.takes(name)) return void this.send(name);
    // Turned off there, which puts its own login back.
    this.sent.delete(name);
    if (sent?.borrowed) this.opts.onChange(name);
  };

  /** One at a time for each machine, with the login as it is once it's this one's turn. */
  private send(name: string): Promise<void> {
    if (!this.takes(name)) return Promise.resolve();
    const sent = this.sent.get(name) ?? {};
    this.sent.set(name, sent);
    // What was sent before the server restarted is only known there.
    if (!sent.connected) sent.borrowed = this.machine(name)?.borrowsClaude ?? sent.borrowed;
    sent.connected = true;
    const next = (sent.sending ?? Promise.resolve()).then(() => this.put(name, sent));
    sent.sending = next;
    return next;
  }

  private async put(name: string, sent: Sent) {
    // Nothing of a failure is logged: it could quote the login.
    try {
      const own = this.isOwn(name);
      const lent = own ? undefined : await this.lend();
      // This machine may only be logged out for a moment: the others stay as they are.
      if (!own && (!lent || "not" in lent)) return;
      const { did } = await this.opts.machines.ask(
        name,
        "/claude-login",
        LoginAnswer,
        lent && "login" in lent
          ? { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(lent.login) }
          : { method: "DELETE" },
        ANSWER,
      );
      sent.did = did;
      if (did !== "busy" && did !== "failed") sent.borrowed = isShared(did);
      if (did === "switched" || did === "gave-back") this.opts.onChange(name);
      if (!lent || "not" in lent || !isShared(did)) return;
      sent.token = createHash("sha256").update(lent.login.tokens.accessToken).digest("hex");
      this.goOn(name, sent);
    } catch {
      sent.did = "failed";
    }
  }

  /** Runs the turns that wait for a login again, once for each login: one that's refused doesn't run them forever. */
  private goOn(name: string, sent: Sent) {
    if (!sent.token || sent.token === sent.tried || !this.opts.waits(name)) return;
    sent.tried = sent.token;
    this.opts.goOn(name);
  }
}
