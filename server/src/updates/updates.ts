import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { type UpdateInfo, UpdateRun, type Version } from "@meatspace/shared";
import { z } from "zod";
import type { Keeps, Work } from "../health/restart-wait";
import { writeJsonFile } from "../json-file";
import { Checkout, FetchError } from "./checkout";

const run = promisify(execFile);
const UNIT = "meatspace-update.service";
/** In the config folder: held by deploy.sh while it runs, and by an update, so only one of them changes the checkout. */
export const DEPLOY_LOCK = "deploy.lock";
/** How often it looks for a newer version, and how often it sees whether that's due. */
const CHECK_MS = 24 * 3600_000;
const DUE_MS = 3600_000;

const Stored = z.object({
  check: z.boolean().default(true),
  checkedAt: z.string().optional(),
  /** The commit last found where this checkout was cloned from. */
  target: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  problem: z.string().optional(),
  said: z.string().optional(),
});

/** Why an update can't be started, in words for the user. */
export class UpdateRefused extends Error {}

/** Whether this process is the service that install.sh set up, which is what a restart of it takes. */
export async function isService() {
  try {
    const { stdout } = await run("systemctl", ["--user", "show", "-p", "MainPID", "--value", "meatspace.service"]);
    await run("systemd-run", ["--version"]);
    return stdout.trim() === String(process.pid);
  } catch {
    return false;
  }
}

type Options = {
  /** The checkout the server runs from. */
  root: string;
  configDir: string;
  isService: () => Promise<boolean>;
  /** What a restart would cut off (see RestartWait). */
  working: (keeps: Keeps) => Work[];
  /** Whether this machine's agents run in a process of their own. */
  agentsApart: boolean;
};

/**
 * Looks for a newer version where this checkout was cloned from, and starts `deploy/update.ts`, which installs it from
 * outside this server. What's fetched and run is the checkout's own: nothing a request says chooses it.
 */
export class Updates {
  private readonly checkout: Checkout;
  /** The commit this server started on. */
  private readonly running: Promise<(Version & { sha: string }) | undefined>;
  private readonly file: string;
  private readonly dir: string;
  private starting = false;
  /** Whether it's a checkout and a service doesn't change while the server runs, and the list is read every few seconds. */
  private known?: Promise<UpdateInfo["kind"]>;

  constructor(private readonly opts: Options) {
    this.checkout = new Checkout(opts.root);
    this.running = this.checkout.version();
    this.file = join(opts.configDir, "updates.json");
    this.dir = join(opts.configDir, "update");
  }

  commit = async () => (await this.running)?.sha;

  private stored() {
    return Stored.parse(existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {});
  }

  private store(change: Partial<z.infer<typeof Stored>>) {
    writeJsonFile(this.file, { ...this.stored(), ...change });
  }

  private kind() {
    this.known ??= this.findKind().catch((e) => {
      this.known = undefined;
      throw e;
    });
    return this.known;
  }

  private async findKind(): Promise<UpdateInfo["kind"]> {
    if (!(await this.running)) return "none";
    return (await this.opts.isService()) ? "button" : "by-hand";
  }

  /** `blockers`: also say why it couldn't be updated as it is now, which takes asking git about every file. */
  async info({ blockers = false } = {}): Promise<UpdateInfo> {
    const [kind, running] = await Promise.all([this.kind(), this.running]);
    const { check, checkedAt, target, problem, said } = this.stored();
    const offered = kind !== "none";
    const newer =
      offered && target && (await this.checkout.isBehind(target)) ? await this.checkout.version(target) : undefined;
    const blocked = blockers && newer ? await this.checkout.blocker(target) : undefined;
    const run = await this.lastRun();
    // A failure is old news once another version runs, updated by hand say.
    const last = run?.state === "failed" && run.from && run.from !== running?.sha ? undefined : run;
    return {
      kind,
      check,
      ...(running && { running: { commit: running.commit, date: running.date } }),
      ...(offered && checkedAt && { checkedAt }),
      ...(newer && { newer: { commit: newer.commit, date: newer.date } }),
      ...(offered && (problem || blocked) && { problem: problem ?? blocked }),
      ...(offered && said && { said }),
      ...(last && { run: last }),
    };
  }

  setCheck(check: boolean) {
    this.store({ check });
  }

  /** Looks now. A failed look is kept, to be shown. */
  async check() {
    const kind = await this.kind();
    if (kind === "none") return;
    const checkedAt = new Date().toISOString();
    try {
      this.store({ checkedAt, target: await this.checkout.fetch(), problem: undefined, said: undefined });
    } catch (e) {
      const said = e instanceof FetchError ? e.said : undefined;
      this.store({ checkedAt, problem: (e as Error).message, said });
    }
  }

  /** Looks once a day, unless the user switched that off. */
  startChecking() {
    const due = () => {
      const { check, checkedAt } = this.stored();
      if (check && (!checkedAt || Date.now() - Date.parse(checkedAt) >= CHECK_MS))
        void this.check().catch((e) => console.error("looking for a newer version:", e));
    };
    setTimeout(due, 30_000).unref();
    setInterval(due, DUE_MS).unref();
  }

  async interrupted() {
    const { target } = this.stored();
    const keeps = !!target && !(await this.checkout.changesAgents(target));
    const work = this.opts.working({ here: keeps && this.opts.agentsApart, elsewhere: keeps });
    return work.map(({ name, doing }) => `${name} (${doing})`);
  }

  private read(): UpdateRun | undefined {
    const file = join(this.dir, "status.json");
    return existsSync(file) ? UpdateRun.parse(JSON.parse(readFileSync(file, "utf8"))) : undefined;
  }

  /** The last update; one whose program is gone without saying how it ended has failed. */
  private async lastRun(): Promise<UpdateRun | undefined> {
    if (this.read()?.state !== "running" || this.starting || (await this.isUpdating())) return this.read();
    // Read again: it may have ended between the two.
    const last = this.read();
    if (last?.state !== "running") return last;
    return { ...last, state: "failed", error: "The update stopped before it finished." };
  }

  private isUpdating() {
    return run("systemctl", ["--user", "is-active", "--quiet", UNIT]).then(
      () => true,
      () => false,
    );
  }

  async start() {
    const running = new UpdateRefused("An update is already running.");
    if (this.starting) throw running;
    this.starting = true;
    try {
      if (await this.isUpdating()) throw running;
      await this.launch();
    } finally {
      this.starting = false;
    }
  }

  private async launch() {
    if ((await this.kind()) !== "button") throw new UpdateRefused("This Meatspace can't update itself.");
    await this.check();
    const { target, problem } = this.stored();
    if (problem) throw new UpdateRefused(problem);
    if (!target || !(await this.checkout.isBehind(target))) throw new UpdateRefused("There's nothing newer.");
    const blocked = await this.checkout.blocker(target);
    if (blocked) throw new UpdateRefused(blocked);
    const { root, configDir } = this.opts;
    const lock = join(configDir, DEPLOY_LOCK);
    await run("flock", ["--nonblock", lock, "true"]).catch((e: { code?: unknown }) => {
      // 1: someone holds it.
      if (e.code !== 1) throw e;
      throw new UpdateRefused("deploy.sh is running here. Update once it's done.");
    });
    // Run from a copy, as the update replaces the original.
    const program = join(root, ".update/update.ts");
    mkdirSync(dirname(program), { recursive: true });
    copyFileSync(join(root, "deploy/update.ts"), program);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const status: UpdateRun = { state: "running", step: "Starting", startedAt: new Date().toISOString() };
    writeJsonFile(join(this.dir, "status.json"), status);
    const path = [dirname(process.execPath), process.env.PATH].join(delimiter);
    // A unit of its own, so the restart of this service doesn't end it, and only one can run.
    await run("systemd-run", [
      "--user",
      "--collect",
      "--quiet",
      `--unit=${UNIT}`,
      `--setenv=PATH=${path}`,
      // A deploy.sh started meanwhile follows the update.
      "flock",
      "--nonblock",
      "--close",
      lock,
      process.execPath,
      program,
      root,
      configDir,
      target,
    ]).catch((e: { stderr?: string; message: string }) => {
      const error = `Couldn't start the update: ${(e.stderr || e.message).trim()}`;
      writeJsonFile(join(this.dir, "status.json"), { ...status, state: "failed", error });
      throw new UpdateRefused(error);
    });
  }
}
