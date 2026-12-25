import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { BUILD } from "./build";
import { dataDir } from "./install";

// The client as a service of the account it was installed by, never root: a systemd user service, or a macOS launch agent.

const UNIT = "meatspace-client.service";
const LABEL = "space.meatspace.client";
const onMac = platform() === "darwin";
const unitFile = () => join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user", UNIT);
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

/** It starts with the machine and again if it fails, but not once it ends by itself: the machine was unpaired. */
export const systemdUnit = ({ command, env }: ServiceSettings) => `[Unit]
Description=Meatspace client
StartLimitIntervalSec=0

[Service]
ExecStart=${command.map((word) => unitWord(word).replaceAll("$", "$$$$")).join(" ")}
${Object.entries(env)
  .map(([name, value]) => `Environment=${unitWord(`${name}=${value}`)}`)
  .join("\n")}
Restart=on-failure
RestartSec=5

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

/**
 * This shell's PATH, so the service finds the programs the user does; last, the client's own Node, Claude and Codex,
 * for a machine without them. `current` moves with an update.
 */
function servicePath(): string {
  const own = join(dataDir(), "current", "bin");
  const now = (process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin").split(":").filter((dir) => dir && dir !== own);
  return [...new Set(now), own].join(":");
}

/** Where the agent CLIs keep their logins and settings, if it isn't the usual place. */
const agentFolders = () =>
  Object.fromEntries(
    ["CLAUDE_CONFIG_DIR", "CODEX_HOME"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
  );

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
  const settings: ServiceSettings = {
    command: [join(current, "bin", "node"), join(current, "client", "main.js"), "run"],
    // The folders as they are in this shell, which the service may not be told.
    env: { PATH: servicePath(), MEATSPACE_CLIENT_DIR: dir, XDG_DATA_HOME: dirname(dataDir()), ...agentFolders() },
    log: join(homedir(), "Library", "Logs", "meatspace-client.log"),
  };
  const file = onMac ? plistFile() : unitFile();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, onMac ? launchAgent(settings) : systemdUnit(settings));
  if (onMac) return startOnMac(file);
  findUserServices();
  // Without it the service ends when the user logs out. It can need an administrator, so its failing is only said.
  if (say("loginctl", ["enable-linger", userInfo().username]).status !== 0)
    console.log(
      `This machine is connected only while you're logged in to it. To change that: sudo loginctl enable-linger ${userInfo().username}`,
    );
  must("systemctl", "--user", "daemon-reload");
  must("systemctl", "--user", "enable", UNIT);
  // Last: an update started from a terminal in Meatspace ends with it.
  must("systemctl", "--user", "restart", UNIT);
}

export function removeService() {
  if (onMac) {
    say("launchctl", ["bootout", `gui/${userInfo().uid}/${LABEL}`]);
    return rmSync(plistFile(), { force: true });
  }
  if (!existsSync(unitFile())) return;
  findUserServices();
  must("systemctl", "--user", "disable", "--now", UNIT);
  rmSync(unitFile());
  must("systemctl", "--user", "daemon-reload");
}

/** The service in a few words, for `status`. */
export function serviceState(): string {
  if (onMac) {
    if (!existsSync(plistFile())) return "none";
    const { status, stdout } = say("launchctl", ["print", `gui/${userInfo().uid}/${LABEL}`]);
    return status === 0 && /state = running/.test(stdout) ? "active" : "stopped";
  }
  if (!existsSync(unitFile())) return "none";
  findUserServices();
  return say("systemctl", ["--user", "is-active", UNIT]).stdout?.trim() || "unknown";
}
