import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { writeJsonFile } from "../json-file";
import { clientDir, forgetServer, loadClientConfig, realFolders, saveClientConfig } from "./config";
import { pair } from "./connect";
import { run } from "./run";

// The Meatspace client: connects this machine to a Meatspace server on another one.

const USAGE = `meatspace-client: connects this machine to a Meatspace server

  pair <address> <code> [--folder <folder>]... [--no-terminals]
                      pair with the server the code came from (Admin, Hosts). Spaces may use only
                      the folders given (${join("~", "meatspace")} if none), and --no-terminals keeps
                      the server from opening terminals here
  run                 stay connected (what the service runs)
  status              what it's paired with, and whether it's connected
  terminals on|off    allow terminals here, or not
  unpair              forget the server; remove the machine there too`;

const stateFile = (dir: string) => join(dir, "state.json");

async function main(argv: string[]) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      folder: { type: "string", multiple: true },
      "no-terminals": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const [command, ...args] = positionals;
  const dir = clientDir();
  if (values.help || !command) return console.log(USAGE);
  switch (command) {
    case "pair": {
      const [server, code] = args;
      if (!server || !code) throw new Error("pair needs the server's address and a code");
      const old = loadClientConfig(dir);
      if (!values.folder && !old) mkdirSync(join(homedir(), "meatspace"), { recursive: true });
      const folders = realFolders(values.folder ?? old?.folders ?? [join(homedir(), "meatspace")]);
      const terminals = values["no-terminals"] ? false : (old?.terminals ?? true);
      const paired = await pair(server, code);
      saveClientConfig(dir, { server: new URL(server).origin, ...paired, folders, terminals });
      return console.log(`paired with ${server} as ${paired.name}`);
    }
    case "run": {
      const stop = new AbortController();
      for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(s, () => stop.abort());
      const onState = (connected: boolean, error?: string) =>
        writeJsonFile(stateFile(dir), { pid: process.pid, connected, at: new Date().toISOString(), error });
      await run(dir, { signal: stop.signal, onState });
      return stop.signal.aborted ? onState(false, "it was stopped") : undefined;
    }
    case "status": {
      const config = loadClientConfig(dir);
      if (!config) return console.log("not paired");
      console.log(`server:    ${config.server}, as ${config.name}`);
      console.log(`connected: ${connection(dir)}`);
      console.log(`folders:   ${config.folders.join(", ")}`);
      return console.log(`terminals: ${config.terminals ? "on" : "off"}`);
    }
    case "terminals": {
      const config = loadClientConfig(dir);
      if (!config) throw new Error("this machine isn't paired yet");
      if (args[0] !== "on" && args[0] !== "off") throw new Error("terminals on, or terminals off");
      return saveClientConfig(dir, { ...config, terminals: args[0] === "on" });
    }
    case "unpair":
      return forgetServer(dir);
    default:
      throw new Error(`no command ${command}\n\n${USAGE}`);
  }
}

/** Whether the client is connected, from what it last wrote. */
function connection(dir: string): string {
  let last: { pid: number; connected: boolean; at: string; error?: string };
  try {
    last = JSON.parse(readFileSync(stateFile(dir), "utf8"));
  } catch {
    return "no: the client hasn't run yet";
  }
  if (!isRunning(last.pid)) return `no: the client isn't running${last.error ? ` (${last.error})` : ""}`;
  return last.connected ? `yes, since ${last.at}` : `no: ${last.error}`;
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

main(process.argv.slice(2)).catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
