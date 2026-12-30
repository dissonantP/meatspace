import { type ChildProcess, spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import type { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import type { ClientUpdate, MachineInfo } from "@meatspace/shared";
import type { CommandPrefix } from "../agents/host-exec";
import { endsWithServer, shellThere } from "./dial";
import { plain } from "./link";
import type { Machines } from "./machines";

// The one update Meatspace starts on a machine, at the user's click: the installer it comes with, given to a shell there,
// as the command the user can copy does (web/src/admin/machines.ts). Nothing of the request is part of it.

/** It gets the agent CLIs, which takes a few minutes. */
const UPDATE_MS = 20 * 60_000;
/** Between asking the command to end and ending it, and for the last of its output once it has ended. */
const GRACE_MS = 3000;
/** How much of what a command said is read, and how much of it is shown. */
const READ = 8000;
const SHOWN = { lines: 12, characters: 1500 };

/**
 * A line after the installer, which the shell gets to only if that ran to its end. A command that ends well without
 * running it, as an SSH key limited to the client does, hasn't updated anything.
 */
const DONE = "meatspace-client-updated";
const NOT_RUN =
  "The command ended without running the installer. If the SSH key is limited to the client, update by hand with another key.";

/** What may have a secret in it: a login in an address, a token or a key. */
const SECRETS = [
  /(?<=\/\/)[^/\s]*@/g,
  /(?<=(?:token|password|passwd|secret|authorization|cookie|api[_-]?key|_auth)["']?\s*[=:]\s*(?:(?:bearer|basic)\s+)?["']?)[^\s"']+/gi,
  /(?<=bearer\s+)[\w.~+/=-]{8,}/gi,
  /\b(?:sk-|npm_|ghp_|github_pat_)[\w-]{8,}/g,
];

/** The last of what a command said, as it's shown: its lines, without control characters or secrets. */
export function lastWords(said: string): string {
  // What was cut from the front may have been what said that the rest of its line is a secret.
  const whole = said.length < READ ? said : said.slice(said.indexOf("\n") + 1);
  const lines = whole
    .split("\n")
    .map((line) => SECRETS.reduce((text, secret) => text.replace(secret, "…"), plain(line)).trim())
    .filter(Boolean);
  return lines.slice(-SHOWN.lines).join("\n").slice(-SHOWN.characters);
}

/** Ends the command and whatever it started here. */
function endGroup(child: ChildProcess, signal: NodeJS.Signals) {
  try {
    if (child.pid) process.kill(-child.pid, signal);
  } catch {
    // It's gone.
  }
}

/** Gives `installer` to a shell on the machine; why that failed, in the command's own words, if it did. */
export function runInstaller(
  prefix: CommandPrefix,
  installer: string,
  flags: readonly string[],
  ms = UPDATE_MS,
): Promise<string | undefined> {
  if (!existsSync(installer)) return Promise.resolve(`There's no installer at ${installer}: run npm run build.`);
  return runScript(prefix, createReadStream(installer), { flags, ms, notRun: NOT_RUN });
}

type How = { flags?: readonly string[]; ms: number /** Why it ended well without running it. */; notRun: string };

/** Gives `script` to a shell on the machine; why it didn't run to its end, in the command's own words, if it didn't. */
export function runScript(
  prefix: CommandPrefix,
  script: Readable,
  { flags = [], ms, notRun }: How,
): Promise<string | undefined> {
  const [program, ...args] = shellThere(prefix);
  const child = spawn(program, [...args, ...(flags.length ? ["-s", "--", ...flags] : [])], { detached: true });
  endsWithServer(child);
  const said = { out: "", err: "" };
  child.stdout.on("data", (chunk: Buffer) => {
    said.out = (said.out + chunk).slice(-READ);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    said.err = (said.err + chunk).slice(-READ);
  });
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", () => undefined);
  script
    .on("error", () => endGroup(child, "SIGTERM"))
    .on("end", () => child.stdin.end(`\necho ${DONE}\n`))
    .pipe(child.stdin, { end: false });
  return new Promise((done) => {
    let late = false;
    const limit = setTimeout(() => {
      late = true;
      endGroup(child, "SIGTERM");
      setTimeout(() => endGroup(child, "SIGKILL"), GRACE_MS).unref();
    }, ms);
    limit.unref();
    // Something it left running may hold its output open.
    child.once("exit", () => {
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, GRACE_MS).unref();
    });
    child.once("error", (e) => done(`can't run ${program}: ${e.message}`));
    child.once("close", (code, signal) => {
      clearTimeout(limit);
      const ran = said.out.split("\n").includes(DONE);
      const words = lastWords(said.err) || lastWords(said.out.replace(DONE, ""));
      if (late) return done([words, "It took too long, so Meatspace stopped waiting."].filter(Boolean).join("\n"));
      if (code === 0) return done(ran ? undefined : notRun);
      done(words || `the command ended with ${code ?? signal}`);
    });
  });
}

/** How often a machine that may sleep is told it's still in use. */
const AWAKE_MS = 20_000;

/** How long the client gets to be back on the new version after the installer ran. */
const BACK_MS = 60_000;
const NOT_NEW = "The installer ran, but the client there is still on the old version.";

/** Why an update can't start now. */
export class CantUpdate extends Error {}

type Started = {
  update: ClientUpdate;
  /** The command that reached the machine: another one is another matter. */
  prefix: CommandPrefix;
  ranAt?: number;
  /** Its machine has since been seen on the new version. */
  current?: boolean;
};

/** The updates the user started, by machine; kept while the server runs. */
export class ClientUpdates {
  private readonly updates = new Map<string, Started>();

  constructor(
    private readonly machines: Pick<Machines, "list" | "prefixOf" | "keepAwake" | "tryNow">,
    private readonly installer: string,
    private readonly ms = UPDATE_MS,
    private readonly backMs = BACK_MS,
    /** Whether something else is being run there, which an update would restart the client under. */
    private readonly busy: (name: string) => boolean = () => false,
  ) {}

  /**
   * The machine's, while it says something: a failed one goes once the machine is seen with nothing to update, however
   * it got there, and one that ran goes when there's another update after that, or fails if the machine stays on the old
   * version.
   */
  of({ name, connected, needs, updateAvailable }: MachineInfo): ClientUpdate | undefined {
    const started = this.updates.get(name);
    if (!started || started.update.state === "running") return started?.update;
    const offered = needs === "update" || !!updateAvailable;
    const current = connected && !offered;
    const ran = started.update.state === "ran";
    if (
      !isDeepStrictEqual(started.prefix, this.machines.prefixOf(name)) ||
      (current && !ran) ||
      (offered && started.current)
    )
      this.updates.delete(name);
    else if (current) started.current = true;
    else if (connected && ran && Date.now() - (started.ranAt ?? 0) >= this.backMs)
      started.update = { state: "failed", said: NOT_NEW };
    return this.updates.get(name)?.update;
  }

  /** Starts the machine's, which goes on by itself; CantUpdate if there's none to start. */
  start(machine: MachineInfo) {
    const { name, connected, needs, updateAvailable, claudeAccounts, meatspace } = machine;
    const prefix = this.machines.prefixOf(name);
    if (!prefix || !(needs === "update" || (connected && updateAvailable)))
      throw new CantUpdate(`there's no update for ${name} to run now`);
    if (this.updates.get(name)?.update.state === "running") throw new CantUpdate(`${name} is being updated already`);
    if (this.busy(name)) throw new CantUpdate(`something is being run on ${name} already`);
    const started: Started = { update: { state: "running" }, prefix };
    this.updates.set(name, started);
    // One from before it could be: its owner was never asked, so the dialog says by the button what this does.
    const flags = claudeAccounts === undefined && !meatspace ? ["--claude-accounts"] : [];
    const awake = setInterval(() => this.machines.keepAwake(name), AWAKE_MS);
    this.machines.keepAwake(name);
    void runInstaller(prefix, this.installer, flags, this.ms).then((said) => {
      clearInterval(awake);
      started.ranAt = Date.now();
      started.update = said === undefined ? { state: "ran" } : { state: "failed", said };
      console.log(`client update on ${name}: ${said === undefined ? "ran" : "failed"}`);
      // Rather than when it's next due.
      if (said === undefined) void this.machines.tryNow(name);
    });
  }
}

/** Whether an update of the machine's client is running. */
export function isUpdating(
  updates: Pick<ClientUpdates, "of"> | undefined,
  machines: Pick<Machines, "list">,
  name: string,
): boolean {
  const machine = machines.list().find((m) => m.name === name);
  return !!machine && updates?.of(machine)?.state === "running";
}
