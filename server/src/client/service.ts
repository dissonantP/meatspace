import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { writeJsonFile } from "../json-file";
import { lockedBy } from "../lock";
import { BUILD } from "./build";
import {
  clientLog,
  forgetStartEnv,
  hasNoServiceManager,
  isInstalled,
  keepStartEnv,
  startClient,
  stopAgents,
  stopClient,
  takeStartEnv,
} from "./detached";
import { dataDir } from "./install";
import { isRunning } from "./socket";

// The client as a service of the account it was installed by, never root: a systemd user service, a macOS launch agent, or
// on a Linux with no service manager processes of its own (./detached.ts).

const UNIT = "meatspace-client.service";
/** What runs the agents, on Linux: apart from the client, so that they go on while that is replaced. */
const AGENTS_UNIT = "meatspace-client-agents.service";
const LABEL = "space.meatspace.client";
const onMac = platform() === "darwin";
const unitFile = (unit = UNIT) =>
  join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user", unit);
const plistFile = () => join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);

export type ServiceSettings = {
  command: string[];
  env: Record<string, string>;
  /** Where macOS puts what it prints; Linux has the journal. */
  log: string;
};

/** A word in a systemd unit, as it is. */
const unitWord = (word: string) =>
  `"${word.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("\n", "\\n")}"`;

const execStart = (command: string[]) => command.map((word) => unitWord(word).replaceAll("$", "$$$$")).join(" ");
const environment = (env: Record<string, string>) =>
  Object.entries(env)
    .map(([name, value]) => `Environment=${unitWord(`${name}=${value}`)}`)
    .join("\n");

/** It starts with the machine and again if it fails, but not once it ends by itself: its settings can't be used. */
export const systemdUnit = ({ command, env }: ServiceSettings) => `[Unit]
Description=Meatspace client
Wants=meatspace-client-agents.service
After=meatspace-client-agents.service
StartLimitIntervalSec=0

[Service]
ExecStart=${execStart(command)}
${environment(env)}
Restart=on-failure
RestartSec=5
# What a Site or an agent runs may be ended for its memory; the rest goes on.
OOMPolicy=continue

[Install]
WantedBy=default.target
`;

/**
 * What runs the agents (agents/holder/main.ts). It starts again however it ends: the client ends it for a new version,
 * or when no agent may go on. `program` isn't there with a client from before it, which runs the agents itself.
 */
export const agentsUnit = ({ command, env }: Pick<ServiceSettings, "command" | "env">, program: string) => `[Unit]
Description=Meatspace client: agents
ConditionPathExists=${program.replaceAll("%", "%%")}
StartLimitIntervalSec=0

[Service]
ExecStart=${execStart(command)}
${environment(env)}
# The chats are in its memory.
LimitCORE=0
# When memory runs out, only the agent whose process is ended for it goes.
OOMPolicy=continue
# Only it is told to end, so its agents' end isn't taken for a crash of theirs.
KillMode=mixed
Restart=always
RestartSec=1

[Install]
WantedBy=default.target
`;

const xml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const launchAgent = ({ command, env, log }: ServiceSettings) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${command.map((word) => `<string>${xml(word)}</string>`).join("")}</array>
  <key>EnvironmentVariables</key><dict>${Object.entries(env)
    .map(([name, value]) => `<key>${name}</key><string>${xml(value)}</string>`)
    .join("")}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`;

type Env = Record<string, string | undefined>;

/**
 * What a terminal of the user's has set: started over SSH, the installer gets almost nothing of it. Their own shell is
 * asked, whichever that is, between marks as it may print things of its own; if it doesn't answer, only what's set here counts.
 */
export function shellEnv(shell = userInfo().shell || process.env.SHELL || "/bin/sh"): Env {
  const mark = `meatspace-${process.pid}`;
  const { stdout } = spawnSync(shell, ["-ilc", `echo ${mark}; env; echo ${mark}`], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 10_000,
    killSignal: "SIGKILL",
  });
  const lines = stdout?.split(`${mark}\n`)[1]?.split("\n") ?? [];
  return Object.fromEntries(
    lines.flatMap((line) =>
      /^\w+=/.test(line) ? [[line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]] : [],
    ),
  );
}

/**
 * The user's PATH, so the service finds the programs they do; last, the client's own Node, Claude and Codex, for a
 * machine without them. `current` moves with an update.
 */
export function servicePath(theirs: Env, own = join(dataDir(), "current", "bin")): string {
  const now = [theirs.PATH, process.env.PATH, "/usr/local/bin:/usr/bin:/bin"].flatMap((path) => path?.split(":") ?? []);
  return [...new Set(now.filter((dir) => dir && dir !== own)), own].join(":");
}

const savedFile = (dir: string) => join(dir, "service.json");

/** Where the agent CLIs keep their logins and settings, if it isn't the usual place: as set here, or in the user's shell, or before. */
function agentFolders(dir: string, theirs: Env): Record<string, string> {
  let before: Env = {};
  try {
    before = JSON.parse(readFileSync(savedFile(dir), "utf8"));
  } catch {
    // The first time.
  }
  const names = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"];
  const folders = Object.fromEntries(
    names.flatMap((name) => {
      const folder = process.env[name] || theirs[name] || before[name];
      return folder ? [[name, folder]] : [];
    }),
  );
  writeJsonFile(savedFile(dir), folders);
  return folders;
}

const say = (command: string, args: string[]) => spawnSync(command, args, { encoding: "utf8" });

/** Runs it; fails with what it said. */
function must(command: string, ...args: string[]) {
  const { status, stderr, error } = say(command, args);
  if (status !== 0) throw new Error(`${command} ${args.join(" ")}: ${error?.message ?? stderr.trim()}`);
}

/** For a login without a session of its own (su, some SSH setups), where systemctl can't tell whose services are meant. */
function findUserServices() {
  process.env.XDG_RUNTIME_DIR ??= `/run/user/${userInfo().uid}`;
}

/**
 * Loads the launch agent `$2` in the domain `$0`, in place of the one labelled `$1`. macOS doesn't do both itself: one
 * that's unloaded can take a moment to go, and until then no other can be loaded.
 */
export const RELOAD = `
launchctl bootout "$0/$1" 2>/dev/null
n=0; while launchctl print "$0/$1" >/dev/null 2>&1 && [ $n -lt 30 ]; do sleep 1; n=$((n+1)); done
n=0; until launchctl bootstrap "$0" "$2" 2>/dev/null; do [ $n -lt 10 ] || exit 1; sleep 1; n=$((n+1)); done`;

async function startOnMac(file: string) {
  const domain = `gui/${userInfo().uid}`;
  if (say("launchctl", ["print", domain]).status !== 0)
    throw new Error(
      "A Mac runs services only for someone logged in at its screen. Log in there, then run: ~/.local/bin/meatspace-client service install",
    );
  // On its own: an update started from a terminal in Meatspace, or by an agent, ends with the client.
  const reload = spawn("sh", ["-c", RELOAD, domain, LABEL, file], { detached: true, stdio: "ignore" });
  const [status] = await once(reload, "exit");
  if (status !== 0) throw new Error(`macOS didn't start the client. To see why: launchctl bootstrap ${domain} ${file}`);
}

/** Makes it a service that's started now and with the machine, or starts the one there is again. */
export async function installService(dir: string) {
  if (!BUILD) throw new Error("only an installed client can be a service");
  const current = join(dataDir(), "current");
  const node = join(current, "bin", "node");
  const theirs = shellEnv();
  const folders = {
    PATH: servicePath(theirs),
    XDG_DATA_HOME: dirname(dataDir()),
    ...agentFolders(dir, theirs),
  };
  const settings: ServiceSettings = {
    command: [node, clientProgram(), "run", ...(onMac ? [] : ["--agents-apart"])],
    // The folders as they are here, which the service may not be told.
    env: { ...folders, MEATSPACE_CLIENT_DIR: dir },
    log: join(homedir(), "Library", "Logs", "meatspace-client.log"),
  };
  if (hasNoServiceManager()) return installDetached(dir, settings.env);
  const file = onMac ? plistFile() : unitFile();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, onMac ? launchAgent(settings) : systemdUnit(settings));
  if (onMac) return startOnMac(file);
  findUserServices();
  // Without it the service ends when the user logs out. It can need an administrator, so its failing is only said.
  if (say("loginctl", ["enable-linger", userInfo().username]).status !== 0)
    console.log(
      `The client runs only while you're logged in to this machine. To change that: sudo loginctl enable-linger ${userInfo().username}`,
    );
  const program = agentsProgram();
  const agents = { command: [node, program, agentsFolder(dir), "--needs-modes"], env: folders };
  writeFileSync(unitFile(AGENTS_UNIT), agentsUnit(agents, program));
  must("systemctl", "--user", "daemon-reload");
  must("systemctl", "--user", "enable", UNIT, AGENTS_UNIT);
  // Not again if it runs: its agents go on, and the new version takes over once none is at anything.
  must("systemctl", "--user", "start", AGENTS_UNIT);
  // Last: an update started from a terminal in Meatspace ends with it.
  must("systemctl", "--user", "restart", UNIT);
}

async function installDetached(dir: string, env: Record<string, string>) {
  // Before the one that runs is ended: an update from a terminal in Meatspace ends with it, and Meatspace's next
  // connection then starts the client by this.
  keepStartEnv(dir, env);
  // So that it still gets to starting the client itself.
  process.on("SIGHUP", () => undefined);
  await stopClient(dir);
  takeStartEnv(dir);
  await startClient(dir, clientProgram());
  if (!(await isRunning(dir))) throw new Error(`the client didn't start: see ${clientLog(dir)}`);
}

export const clientProgram = () => join(dataDir(), "current", "client", "main.js");

/** What runs the agents, in the client that starts next. */
export const agentsProgram = () => join(dataDir(), "current", "agents", "main.js");
/** Where it's reached. */
export const agentsFolder = (dir: string) => join(dir, "agents");

export async function removeService(dir: string) {
  if (hasNoServiceManager()) {
    if (!isInstalled(dir)) return;
    // First, so that Meatspace doesn't start it again.
    forgetStartEnv(dir);
    await stopClient(dir);
    return stopAgents(agentsFolder(dir));
  }
  if (onMac) {
    say("launchctl", ["bootout", `gui/${userInfo().uid}/${LABEL}`]);
    return rmSync(plistFile(), { force: true });
  }
  const there = [UNIT, AGENTS_UNIT].filter((unit) => existsSync(unitFile(unit)));
  if (!there.length) return;
  findUserServices();
  must("systemctl", "--user", "disable", "--now", ...there);
  for (const unit of there) rmSync(unitFile(unit));
  must("systemctl", "--user", "daemon-reload");
}

/** The service in a few words, for `status`; `agents`: of what runs the agents, "none" if the client does. */
export function serviceState(dir: string, of?: "agents"): string {
  if (hasNoServiceManager()) {
    if (!isInstalled(dir)) return "none";
    const runs = of ? lockedBy(agentsFolder(dir), "holder") : lockedBy(dir, "client");
    return runs === undefined ? "stopped" : "active";
  }
  const unit = of ? AGENTS_UNIT : UNIT;
  if (onMac) {
    if (of) return "none";
    if (!existsSync(plistFile())) return "none";
    const { status, stdout } = say("launchctl", ["print", `gui/${userInfo().uid}/${LABEL}`]);
    return status === 0 && /state = running/.test(stdout) ? "active" : "stopped";
  }
  if (!existsSync(unitFile(unit))) return "none";
  findUserServices();
  return say("systemctl", ["--user", "is-active", unit]).stdout?.trim() || "unknown";
}
