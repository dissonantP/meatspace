import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { SSH_OPTIONS } from "../machines/dial";

// A link dialled over SSH: a key pair for that link alone, and the host key the user's ssh already knows that host by,
// kept with the link. Any other command runs as it is, and is only as safe as that command.

const run = promisify(execFile);

/** What's run there if nothing limits the key: it isn't found, rather than a shell starting. */
const NOTHING_TO_RUN = "meatspace-link";

const isSsh = (command: readonly string[]) => basename(command[0] ?? "") === "ssh";

export const keyFile = (dir: string) => join(dir, "key");
const knownHostsFile = (dir: string) => join(dir, "known_hosts");

/** Makes the link's key pair in `dir`, if it has none; the public key, which the other side is given. */
export async function linkKey(dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = keyFile(dir);
  if (!existsSync(file)) await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "meatspace-link", "-f", file]);
  return readFileSync(`${file}.pub`, "utf8").trim();
}

/** The command that reaches the other side with the link's key alone, lending it nothing. */
export function dialCommand(command: readonly string[], dir: string): [string, ...string[]] {
  const [program = "false", ...args] = command;
  if (!isSsh(command)) return [program, ...args];
  const ours = [
    "IdentitiesOnly=yes",
    "IdentityAgent=none",
    "PreferredAuthentications=publickey",
    "RemoteCommand=none",
    // The key that was known when the link was made, and no other.
    `UserKnownHostsFile=${knownHostsFile(dir)}`,
    "GlobalKnownHostsFile=/dev/null",
    "UpdateHostKeys=no",
  ].flatMap((option) => ["-o", option]);
  return [program, "-i", keyFile(dir), ...ours, ...SSH_OPTIONS, ...args, NOTHING_TO_RUN];
}

/** What ssh would use to reach the host: its settings, as it prints them with `-G`. */
async function sshSettings([program = "ssh", ...args]: readonly string[]) {
  const { stdout } = await run(program, ["-G", ...args], { timeout: 10_000 });
  const settings = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const space = line.indexOf(" ");
    if (space > 0 && !settings.has(line.slice(0, space))) settings.set(line.slice(0, space), line.slice(space + 1));
  }
  return settings;
}

/**
 * Keeps with the link the keys the user's ssh knows the host by, if it hasn't yet; fails if ssh has never been told
 * of that host. A host whose key then changes is refused.
 */
export async function pinHost(command: readonly string[], dir: string): Promise<void> {
  if (!isSsh(command) || existsSync(knownHostsFile(dir))) return;
  const settings = await sshSettings(command);
  const host = settings.get("hostname") ?? "";
  const port = settings.get("port") ?? "22";
  const name = settings.get("hostkeyalias") ?? (port === "22" ? host : `[${host}]:${port}`);
  const files = [settings.get("userknownhostsfile"), settings.get("globalknownhostsfile")]
    .flatMap((list) => list?.split(" ") ?? [])
    .map((file) => file.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
  const found: string[] = [];
  for (const file of files.filter((f) => existsSync(f))) {
    const { stdout } = await run("ssh-keygen", ["-F", name, "-f", file]).catch(() => ({ stdout: "" }));
    found.push(...stdout.split("\n").filter((line) => line && !line.startsWith("#")));
  }
  if (!found.length)
    throw new Error(`ssh here doesn't know ${name} yet: connect to it once with ssh, then the link goes on`);
  mkdirSync(dirname(knownHostsFile(dir)), { recursive: true, mode: 0o700 });
  writeFileSync(knownHostsFile(dir), `${found.join("\n")}\n`, { mode: 0o600 });
}

/** A path as it goes in the command of an authorized_keys line, which the account's shell runs. */
const quoted = (path: string) => {
  if (/["'\\\n]/.test(path)) throw new Error(`the path ${path} can't go into an authorized_keys line`);
  return `'${path}'`;
};

/** The whole line that lets the key of a link run its command and nothing else. */
export const authorizedKeysLine = (command: readonly string[], key: string) =>
  `restrict,command="${command.map(quoted).join(" ")}" ${key}`;
