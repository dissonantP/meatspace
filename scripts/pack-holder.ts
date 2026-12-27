import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PROTOCOL, speaks } from "../server/src/agents/holder/versions.ts";

// The program that runs the agents, in a folder of its own with the agent CLIs it runs, so that a new version of
// Meatspace can be installed beside it while its agents go on:
//   pack-holder.ts id             which version the built one is
//   pack-holder.ts sources        the files it's made of, as paths in the repo
//   pack-holder.ts install <dir>  makes <dir>/<id>, if it isn't there, tries whether it starts, and prints that path
//   pack-holder.ts speaks <copy>  exits 0 if this checkout's server can talk to that copy

const root = resolve(import.meta.dirname, "..");
const bundle = join(root, "server/dist/agents/holder/main.js");
const runScript = join(root, "deploy/run.sh");
/** How long a new version may take to start. */
const START_MS = 60_000;
const ADAPTERS = ["@agentclientprotocol/claude-agent-acp", "@agentclientprotocol/codex-acp"];

type Locked = {
  version?: string;
  integrity?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

/** The packages the adapters need, as the lockfile's paths, but for those left out here (another system's, say). */
function packages(): [path: string, locked: Locked][] {
  const { packages } = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as {
    packages: Record<string, Locked>;
  };
  const found = new Map<string, Locked>();
  /** Node's lookup: in the package's own node_modules, then in each one above it. */
  const add = (name: string, from: string) => {
    for (let at = from; ; at = at.slice(0, Math.max(0, at.lastIndexOf("node_modules/") - 1))) {
      const path = `${at && `${at}/`}node_modules/${name}`;
      const locked = packages[path];
      if (locked && existsSync(join(root, path))) {
        if (found.has(path)) return;
        found.set(path, locked);
        const { dependencies, optionalDependencies, peerDependencies } = locked;
        for (const needed of Object.keys({ ...dependencies, ...optionalDependencies, ...peerDependencies }))
          add(needed, path);
        return;
      }
      if (!at) return;
    }
  };
  for (const name of ADAPTERS) add(name, "");
  for (const name of ADAPTERS) if (!found.has(`node_modules/${name}`)) throw new Error(`${name} isn't installed`);
  return [...found].sort(([a], [b]) => (a < b ? -1 : 1));
}

function id(): string {
  const hash = createHash("sha256");
  for (const file of [bundle, runScript]) hash.update(readFileSync(file)).update("\0");
  for (const [path, { version, integrity }] of packages()) hash.update(`${path} ${version} ${integrity}\n`);
  return hash.digest("hex").slice(0, 12);
}

function sources(): string[] {
  const { outputs } = JSON.parse(readFileSync(join(root, "server/dist/meta.json"), "utf8")) as {
    outputs: Record<string, { inputs: Record<string, unknown> }>;
  };
  const inputs = Object.keys(outputs["dist/agents/holder/main.js"]?.inputs ?? {});
  if (!inputs.length) throw new Error("the build doesn't say what the holder is made of");
  const own = inputs.map((path) => join("server", path)).filter((path) => !path.includes("node_modules/"));
  return [...own, "deploy/run.sh", "deploy/meatspace-agents.service", "package-lock.json"];
}

/** The folder's files as further names of the same ones, which stay as they are when the originals are replaced. */
function link(from: string, to: string) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [join(from, entry.name), join(to, entry.name)];
    // Its own packages come by themselves, if they're needed.
    if (entry.isDirectory() && entry.name === "node_modules") continue;
    if (entry.isDirectory()) link(source, target);
    else if (entry.isFile())
      try {
        linkSync(source, target);
      } catch {
        // On another disk.
        cpSync(source, target);
      }
    else cpSync(source, target, { verbatimSymlinks: true });
  }
}

/** Whether the copy starts at all, as the one that runs is given up for it with nobody looking on. */
async function tryOut(copy: string) {
  const socket = mkdtempSync(join(tmpdir(), "meatspace-agents-"));
  const child = spawn(join(copy, "run.sh"), ["run-agents", socket], { stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  let late: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = (why: string) => reject(new Error(`the new version of what runs the agents ${why}: ${said.trim()}`));
      late = setTimeout(() => fail(`wasn't ready after ${START_MS / 1000} s`), START_MS);
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (data) => {
          said += data;
          if (said.includes("agents: ready")) resolve();
        });
      child.on("error", reject);
      child.on("close", () => fail("doesn't start"));
    });
  } finally {
    clearTimeout(late);
    child.kill("SIGKILL");
    rmSync(socket, { recursive: true, force: true });
  }
}

async function install(folder: string): Promise<string> {
  const target = join(resolve(folder), id());
  if (existsSync(target)) return target;
  // Whole or not at all.
  const making = `${target}.new`;
  rmSync(making, { recursive: true, force: true });
  mkdirSync(making, { recursive: true, mode: 0o700 });
  cpSync(bundle, join(making, "main.js"));
  cpSync(runScript, join(making, "run.sh"));
  writeFileSync(join(making, "package.json"), `${JSON.stringify({ type: "module", protocol: PROTOCOL })}\n`);
  for (const [path] of packages()) link(join(root, path), join(making, path));
  await tryOut(making);
  renameSync(making, target);
  return target;
}

function speaksTo(copy: string): boolean {
  // The first copies don't say.
  const { protocol = 1 } = JSON.parse(readFileSync(join(copy, "package.json"), "utf8")) as { protocol?: number };
  return speaks(protocol);
}

const [, , command, folder] = process.argv;
if (command === "id") console.log(id());
else if (command === "sources") console.log(sources().join("\n"));
else if (command === "install" && folder) console.log(await install(folder));
else if (command === "speaks" && folder) process.exitCode = speaksTo(folder) ? 0 : 1;
else {
  console.error("usage: pack-holder.ts id | sources | install <dir> | speaks <copy>");
  process.exit(2);
}
