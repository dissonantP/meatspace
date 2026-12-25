import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { connectUrl } from "./connect";
import { removeService } from "./service";

// What was installed by deploy/client/install.sh, which also does the updates.

/** Where the installed client is, with its Node and the agent CLIs. */
export const dataDir = () => join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "meatspace-client");

/** Runs the server's own install script, as when it was installed: only ever started on this machine. */
export const update = (server: string) => runInstaller(server, ["--update"]);

/** Only puts the server's client beside the one that's used now, so `update` has little left to do. */
export const getUpdate = (server: string) => runInstaller(server, ["--update", "--get-only"]);

/** Removes every version but this one and `current`, which starts next. Only for the client that runs here. */
export function removeOldVersions() {
  const data = dataDir();
  const kept = [join(data, "current"), join(import.meta.dirname, "..")].flatMap((version) => [
    realpathSync(version),
    dirname(dirname(realpathSync(join(version, "bin", "node")))),
  ]);
  const versions = join(data, "versions");
  const others = [
    ...readdirSync(versions).map((name) => join(versions, name)),
    ...readdirSync(data).flatMap((name) => (name.startsWith("node-") ? [join(data, name)] : [])),
  ].filter((path) => !kept.includes(realpathSync(path)));
  for (const path of others) rmSync(path, { recursive: true, force: true });
}

async function runInstaller(server: string, flags: string[]) {
  connectUrl(server);
  const res = await fetch(`${server}/machines/install.sh`);
  const script = await res.text();
  if (!res.ok || !script.startsWith("#!/bin/sh"))
    throw new Error(`${server} didn't send its install script. A login proxy has to let /machines/ through.`);
  const folder = mkdtempSync(join(tmpdir(), "meatspace-client-"));
  try {
    writeFileSync(join(folder, "install.sh"), script);
    const installer = spawn("sh", [join(folder, "install.sh"), server, ...flags], { stdio: "inherit" });
    const [status] = await once(installer, "exit");
    if (status !== 0) throw new Error("the update didn't finish; the client is as it was, or can be updated again");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Takes the client off this machine: its service, its programs, and its settings in `dir` with its key. */
export function uninstall(dir: string) {
  removeService();
  for (const path of [dir, dataDir(), join(homedir(), ".local", "bin", "meatspace-client")])
    rmSync(path, { recursive: true, force: true });
  console.log(
    "The Meatspace client is gone from this machine. Your folders, and files attached to messages (~/.meatspace), are still here.\nRemove the machine in Meatspace too, in Admin, Hosts.",
  );
}
