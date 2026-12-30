// Updates the checkout Meatspace runs from to a commit it has fetched, and restarts it: what the Update button runs
// (server/src/updates), from a copy, in a unit of its own. It imports nothing of the checkout, which it replaces.
//   update.ts <checkout> <config folder> <commit> [time scale, for tests]
//
// The one that runs is the old version's, updating to any later one. So what it asks of the new one stays as it is:
// `install.sh apply build` and `apply service`, and the script socket's restart-wait, restarting and health.
import { execFile, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const [root = "", config = "", target = "", scale = "1"] = process.argv.slice(2);
const ms = (length: number) => length * Number(scale);
const next = join(root, ".update/next");
const old = join(root, ".update/old");
const statusFile = join(config, "update/status.json");
const logFile = join(config, "update/log");
/** What a build makes, which the running server reads. */
const BUILT = ["node_modules", "server/dist", "web/dist"];
/** How long what's working is waited for: as long as new work is held back for it (HOLD_MS). */
const WAIT_MS = ms(5 * 60_000);
/** How long a new server may take to answer, and how long it then has to stay. */
const START_MS = ms(3 * 60_000);
const STAY_MS = ms(10_000);
/** How long open pages have to hear of the restart. */
const TELL_MS = ms(7000);

const run = promisify(execFile);
const startedAt: string = JSON.parse(readFileSync(statusFile, "utf8")).startedAt;
let step = "Starting";
let from: string | undefined;

/** A command that failed, with the end of what it said. */
class CommandError extends Error {
  readonly output: string;
  constructor(message: string, output: string) {
    super(message);
    this.output = output;
  }
}

function say(state: "running" | "done" | "failed", error?: string, output?: string) {
  writeFileSync(`${statusFile}.tmp`, JSON.stringify({ state, step, startedAt, from, error, output }));
  renameSync(`${statusFile}.tmp`, statusFile);
}

function doing(what: string) {
  step = what;
  appendFileSync(logFile, `== ${what}\n`);
  say("running");
}

const git = async (...args: string[]) => (await run("git", ["-C", root, ...args])).stdout.trim();

/** Runs a command into the log. */
function logged(command: string, args: string[], cwd = root) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data: Buffer) => {
        appendFileSync(logFile, data);
        tail = (tail + data).slice(-3000);
      });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : // From a line's start.
          reject(
            new CommandError(
              `${step} failed.`,
              (tail.length < 3000 ? tail : tail.slice(tail.indexOf("\n") + 1)).trim(),
            ),
          ),
    );
  });
}

/** The server's script route, on its socket; undefined if it doesn't answer. */
function script(method: string, path: string, body?: unknown) {
  return new Promise<{ status: number; body: Record<string, unknown> } | undefined>((resolve) => {
    let token: string;
    try {
      token = readFileSync(join(config, "script-token"), "utf8").trim();
    } catch {
      return resolve(undefined);
    }
    const req = request(
      {
        socketPath: join(config, "script.sock"),
        path: `/api/script/${path}`,
        method,
        timeout: 5000,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      },
      (res) => {
        let text = "";
        res.on("data", (data) => {
          text += data;
        });
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : {} });
          } catch {
            resolve(undefined);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(undefined));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** Unpacks the new version beside the old one and builds it there. Nothing that runs is touched. */
async function build() {
  doing("Building the new version");
  rmSync(next, { recursive: true, force: true });
  rmSync(old, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  const archive = join(root, ".update/next.tar");
  await git("archive", "-o", archive, target);
  await logged("tar", ["-xf", archive, "-C", next]);
  rmSync(archive);
  // The same files under a second name: install.sh only installs anew if the manifests changed.
  const [deps, copy] = [join(root, "node_modules"), join(next, "node_modules")];
  // Where the disk can't link, a plain copy.
  await logged("cp", ["-al", deps, copy]).catch(() => {
    rmSync(copy, { recursive: true, force: true });
    return logged("cp", ["-a", deps, copy]);
  });
  await logged(join(next, "install.sh"), ["apply", "build"], next);
}

/** Waits, a while at most, for what the restart would cut off, holding new work back. */
async function waitForAgents() {
  doing("Waiting for what the restart would interrupt");
  const unchanged = await git("diff", "--quiet", "HEAD", target, "--", "server/src/agents/holder/versions.ts").then(
    () => true,
    () => false,
  );
  const goOn = await run(join(next, "deploy/agents-go-on.sh")).then(
    () => true,
    () => false,
  );
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    const answer = await script("POST", "restart-wait", { until, keepsAgents: goOn, keepsElsewhere: unchanged });
    // No answer is a server that's busy: asked again. Another answer is one that can't say.
    if (answer && (answer.status !== 200 || answer.body.ready)) return;
    await sleep(ms(5000));
  }
}

/** Moves what was built from one folder to another. */
function move(from: string, to: string) {
  for (const part of BUILT) {
    if (!existsSync(join(from, part))) continue;
    mkdirSync(dirname(join(to, part)), { recursive: true });
    renameSync(join(from, part), join(to, part));
  }
}

const boot = async () => (await script("GET", "health"))?.body as { bootId?: string; commit?: string } | undefined;

/** Waits for a server other than `before`, on `commit` if given, that's still there a moment later. */
async function comesUp(before: string | undefined, commit?: string) {
  const until = Date.now() + START_MS;
  while (Date.now() < until) {
    await sleep(ms(2000));
    const now = await boot();
    if (!now?.bootId || now.bootId === before || (commit && now.commit !== commit)) continue;
    await sleep(STAY_MS);
    if ((await boot())?.bootId === now.bootId) return;
  }
  throw new Error("The new version didn't come up and stay up. Why is in the log: journalctl --user -u meatspace.");
}

async function restart(commit?: string) {
  const before = (await boot())?.bootId;
  await logged(join(root, "install.sh"), ["apply", "service"]);
  await comesUp(before, commit);
}

/** Puts the old version back, after the new one took its place. */
async function goBack(commit: string) {
  doing("Going back to the version before");
  // Left by the new version's install.sh, it would have the old server end the agents.
  rmSync(join(process.env.XDG_RUNTIME_DIR ?? "", "meatspace-agents/update-waits"), { force: true });
  // What was built first: it's what runs, whatever becomes of the checkout.
  rmSync(next, { recursive: true, force: true });
  move(root, next);
  move(old, root);
  // Refuses rather than overwrite a change made meanwhile.
  const reset = await git("reset", "--keep", commit).then(
    () => undefined,
    (e: Error) => e,
  );
  // A version that kept crashing has used up its starts.
  await run("systemctl", ["--user", "reset-failed", "meatspace.service"]).catch(() => {});
  await restart();
  if (reset) throw new Error(`The checkout couldn't be put back: ${reset.message}`);
}

async function update() {
  const commit = await git("rev-parse", "HEAD");
  from = commit;
  await build();
  await waitForAgents();
  doing("Installing the new version");
  if ((await git("status", "--porcelain")) || (await git("rev-parse", "HEAD")) !== commit)
    throw new Error("The checkout changed while the new version was built, so it wasn't installed.");
  await git("merge", "--ff-only", "--quiet", target);
  try {
    move(root, old);
    move(next, root);
    await script("POST", "restarting");
    await sleep(TELL_MS);
    doing("Restarting");
    await restart(target);
  } catch (e) {
    const failed = step;
    const { message, output } = e as Partial<CommandError> & Error;
    await goBack(commit).catch((back: Error) => {
      throw new CommandError(`${message} Going back to the version before failed too: ${back.message}`, output ?? "");
    });
    step = failed;
    throw new CommandError(`${message} The version before is running again.`, output ?? "");
  }
}

writeFileSync(logFile, "", { mode: 0o600 });
try {
  await update();
  step = "Updated";
  say("done");
  // Kept when going back failed: it's then the only build that worked.
  rmSync(old, { recursive: true, force: true });
} catch (e) {
  const { message, output } = e as Partial<CommandError> & Error;
  say("failed", message, output);
  process.exitCode = 1;
} finally {
  await script("DELETE", "restart-wait");
  rmSync(next, { recursive: true, force: true });
}
