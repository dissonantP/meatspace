import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { LoosestMode } from "@meatspace/shared";
import { writeJsonFile } from "../json-file";
import { BUILD } from "./build";
import { clientDir, forgetServer, loadClientConfig, realFolders, saveClientConfig } from "./config";
import { connectUrl, pair } from "./connect";
import { removeOldVersions, uninstall, update } from "./install";
import { isRunning } from "./lock";
import { RELEASE } from "./release";
import { run } from "./run";
import { installService, removeService, serviceState } from "./service";

// The Meatspace client: connects this machine to a Meatspace server on another one.

const USAGE = `meatspace-client: connects this machine to a Meatspace server

  status              what it's paired with, and whether it's connected
  folders [<folder>]...
                      the folders spaces here may use, or a new list of them
  terminals on|off    allow terminals here, or not
  loosest-mode ask|accept-edits|auto|bypass
                      the loosest permission mode agents here may be put in (auto at first);
                      changing it ends the agents running here, whose sessions go on when next used
  auto-update on|off  update by itself when nothing runs here (off at first): that lets the
                      server supply what runs on this machine, whenever it has something new
  update              get the client the server has now; ends the agents running here, whose
                      sessions go on when they're next used
  pair <address> [--folder <folder>]... [--terminals | --no-terminals]
                      pair with a server, with the code it shows (Admin, Hosts), typed in or on
                      stdin. Spaces may use only the folders given (those it had, or ~/meatspace, if none)
  unpair              forget the server; remove the machine there too
  uninstall           take the client off this machine, with its settings
  service install|remove
                      start it with this account and keep it running, or stop that
  run                 stay connected (what the service runs)`;

/** Permission modes as Meatspace names them to the user. */
const MODES: Record<string, LoosestMode> = {
  ask: "default",
  "accept-edits": "acceptEdits",
  auto: "auto",
  bypass: "bypassPermissions",
};
const nameOfMode = (mode: LoosestMode) => Object.keys(MODES).find((name) => MODES[name] === mode);

function paired(dir: string) {
  const config = loadClientConfig(dir);
  if (!config) throw new Error("this machine isn't paired yet");
  return config;
}

function isOn(what: string, word: string | undefined) {
  if (word !== "on" && word !== "off") throw new Error(`${what} on, or ${what} off`);
  return word === "on";
}

const stateFile = (dir: string) => join(dir, "state.json");

async function main(argv: string[]) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      folder: { type: "string", multiple: true },
      terminals: { type: "boolean" },
      "no-terminals": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const [command, ...args] = positionals;
  const dir = clientDir();
  if (values.help || !command) return console.log(USAGE);
  switch (command) {
    case "pair": {
      const [server] = args;
      if (!server) throw new Error("pair needs the server's address");
      connectUrl(server);
      const code = await askCode();
      const old = loadClientConfig(dir);
      if (!values.folder && !old) mkdirSync(join(homedir(), "meatspace"), { recursive: true });
      const folders = realFolders(values.folder ?? old?.folders ?? [join(homedir(), "meatspace")]);
      const terminals = !values["no-terminals"] && (values.terminals ?? old?.terminals ?? true);
      const pairing = await pair(server, code);
      // The rest as it was set here, or as it is at first.
      saveClientConfig(dir, { ...old, server: new URL(server).origin, ...pairing, folders, terminals });
      return console.log(`paired with ${server} as ${pairing.name}`);
    }
    case "run": {
      const stop = new AbortController();
      for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(s, () => stop.abort());
      let tidy = !BUILD;
      const onState = (connected: boolean, error?: string) => {
        writeJsonFile(stateFile(dir), { connected, at: new Date().toISOString(), error });
        if (tidy || !connected) return;
        // Once it works, and is known to be the only one that runs.
        tidy = true;
        try {
          removeOldVersions();
        } catch (e) {
          console.error(`older versions couldn't be removed: ${(e as Error).message}`);
        }
      };
      try {
        loadClientConfig(dir);
      } catch (e) {
        // Ended well, so the service doesn't start it again and again.
        const why = `${(e as Error).message}\nOnce that's put right: meatspace-client service install`;
        console.error(why);
        return onState(false, why);
      }
      await run(dir, { signal: stop.signal, onState });
      return stop.signal.aborted ? onState(false, "it was stopped") : undefined;
    }
    case "status": {
      const config = loadClientConfig(dir);
      if (!config) return console.log("not paired");
      console.log(`server:    ${config.server}, as ${config.name}`);
      console.log(`connected: ${await connection(dir)}`);
      console.log(`folders:   ${config.folders.join(", ")}`);
      console.log(`terminals: ${config.terminals ? "on" : "off"}`);
      console.log(`loosest:   ${nameOfMode(config.loosestMode)}`);
      console.log(`updates:   ${config.autoUpdate ? "by itself" : "with meatspace-client update"}`);
      console.log(`service:   ${serviceState()}`);
      return console.log(`release:   ${RELEASE}${BUILD ? ` (${BUILD})` : ", not an installed one"}`);
    }
    case "terminals":
      return saveClientConfig(dir, { ...paired(dir), terminals: isOn(command, args[0]) });
    case "auto-update":
      return saveClientConfig(dir, { ...paired(dir), autoUpdate: isOn(command, args[0]) });
    case "loosest-mode": {
      const loosestMode = MODES[args[0] ?? ""];
      if (!loosestMode) throw new Error(`loosest-mode ${Object.keys(MODES).join(", ")}`);
      return saveClientConfig(dir, { ...paired(dir), loosestMode });
    }
    case "folders": {
      const config = paired(dir);
      if (args.length) saveClientConfig(dir, { ...config, folders: realFolders(args) });
      return console.log((args.length ? realFolders(args) : config.folders).join("\n"));
    }
    case "unpair":
      return forgetServer(dir);
    case "update": {
      const config = loadClientConfig(dir);
      if (!config) throw new Error("this machine isn't paired, so there's no server to update from");
      return update(config.server);
    }
    case "uninstall":
      return uninstall(dir);
    case "service":
      if (args[0] === "install") {
        const started = new Date().toISOString();
        await installService(dir);
        return untilConnected(dir, started);
      }
      if (args[0] === "remove") return removeService();
      throw new Error("service install, or service remove");
    default:
      throw new Error(`no command ${command}\n\n${USAGE}`);
  }
}

/** The pairing code, typed in or on stdin: not on the command line, which others here can see. */
async function askCode(): Promise<string> {
  const lines = createInterface({ input: process.stdin });
  if (process.stdin.isTTY) process.stdout.write("Code from Meatspace: ");
  for await (const line of lines) {
    lines.close();
    return line;
  }
  throw new Error("pair needs the code Meatspace shows");
}

type State = { connected: boolean; at: string; error?: string };

/** What the client last wrote; undefined if it hasn't run. */
function lastState(dir: string): State | undefined {
  try {
    return JSON.parse(readFileSync(stateFile(dir), "utf8"));
  } catch {
    return undefined;
  }
}

/** Gives the service just started a while to connect, so the `status` after an install says how it went. */
async function untilConnected(dir: string, started: string) {
  for (let i = 0; i < 60; i++) {
    const last = lastState(dir);
    if (last?.connected && last.at >= started) return;
    await sleep(250);
  }
}

/** Whether the client is connected. */
async function connection(dir: string): Promise<string> {
  const last = lastState(dir);
  if (!last) return "no: the client hasn't run yet";
  if (!(await isRunning(dir))) return `no: the client isn't running${last.error ? ` (${last.error})` : ""}`;
  return last.connected ? `yes, since ${last.at}` : `no: ${last.error}`;
}

main(process.argv.slice(2)).catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
