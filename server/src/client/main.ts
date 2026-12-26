import { mkdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { LoosestMode } from "@meatspace/shared";
import { writeJsonFile } from "../json-file";
import { BUILD } from "./build";
import {
  addressOf,
  type ClientConfig,
  clientDir,
  forget,
  loadClientConfig,
  realFolders,
  saveClientConfig,
} from "./config";
import { removeOldVersions, uninstall } from "./install";
import { RELEASE } from "./release";
import { run } from "./run";
import { installService, removeService, serviceState } from "./service";
import { serveSites } from "./sites-process";
import { attach, isRunning } from "./socket";

// The Meatspace client: what a Meatspace on another machine works with on this one.

const USAGE = `meatspace-client: lets a Meatspace on another machine work on this one

  status              whether Meatspace is connected, and what's allowed here
  folders [<folder>]...
                      the folders spaces here may use, or a new list of them
  terminals on|off    allow terminals here, or not
  loosest-mode ask|accept-edits|auto|bypass
                      the loosest permission mode agents here may be put in (auto at first);
                      changing it ends the agents running here, whose sessions go on when next used
  sites-listen <address>:<port>
                      where Sites are served on this machine, for its web server to pass on
                      (127.0.0.1:8466 at first): one of its addresses, never all
  forget              let another Meatspace have this machine: it belongs to the first that
                      connected, which can't have it again for ten minutes. Ends what runs here
  uninstall           take the client off this machine, with its settings

Used by the installer, the service and Meatspace itself:

  setup [--folder <folder>]... [--terminals | --no-terminals]
                      what's allowed here at first: the folders given, or ~/meatspace
  service install|remove
                      start it with this account and keep it running, or stop that
  run                 what the service runs
  sites               what serves the Sites, started by the above
  attach              what Meatspace starts here, over SSH say, to reach it`;

/** Permission modes as Meatspace names them to the user. */
const MODES: Record<string, LoosestMode> = {
  ask: "default",
  "accept-edits": "acceptEdits",
  auto: "auto",
  bypass: "bypassPermissions",
};
const nameOfMode = (mode: LoosestMode) => Object.keys(MODES).find((name) => MODES[name] === mode);

function settings(dir: string) {
  const config = loadClientConfig(dir);
  if (!config) throw new Error("this machine isn't set up yet: meatspace-client setup");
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
    case "attach":
      await attach(dir);
      // Its stdin may stay open for as long as the connection to this machine does.
      process.exit();
      break;
    case "setup": {
      const old = loadClientConfig(dir);
      if (!values.folder && !old) mkdirSync(join(homedir(), "meatspace"), { recursive: true });
      const folders = realFolders(values.folder ?? old?.folders ?? [join(homedir(), "meatspace")]);
      const terminals = !values["no-terminals"] && (values.terminals ?? old?.terminals ?? true);
      return saveClientConfig(dir, { ...old, folders, terminals });
    }
    case "run": {
      const stop = new AbortController();
      for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(s, () => stop.abort());
      let tidy = !BUILD;
      const onState = (connected: boolean) => {
        writeJsonFile(stateFile(dir), { connected, at: new Date().toISOString() } satisfies State);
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
        return console.error(`${(e as Error).message}\nOnce that's put right: meatspace-client service install`);
      }
      return run(dir, { signal: stop.signal, onState });
    }
    case "status": {
      const config = loadClientConfig(dir);
      if (!config) return console.log("not set up");
      console.log(`connected: ${await connection(dir)}`);
      console.log(`folders:   ${config.folders.join(", ")}`);
      console.log(`terminals: ${config.terminals ? "on" : "off"}`);
      console.log(`loosest:   ${nameOfMode(config.loosestMode)}`);
      console.log(`Sites:     ${await sitesState(config)}`);
      console.log(`service:   ${serviceState()}`);
      return console.log(`release:   ${RELEASE}${BUILD ? ` (${BUILD})` : ", not an installed one"}`);
    }
    case "terminals":
      return saveClientConfig(dir, { ...settings(dir), terminals: isOn(command, args[0]) });
    case "loosest-mode": {
      const loosestMode = MODES[args[0] ?? ""];
      if (!loosestMode) throw new Error(`loosest-mode ${Object.keys(MODES).join(", ")}`);
      return saveClientConfig(dir, { ...settings(dir), loosestMode });
    }
    case "folders": {
      const config = settings(dir);
      if (args.length) saveClientConfig(dir, { ...config, folders: realFolders(args) });
      return console.log((args.length ? realFolders(args) : config.folders).join("\n"));
    }
    case "sites-listen":
      return saveClientConfig(dir, { ...settings(dir), sitesListen: args[0] ?? "" });
    case "sites":
      return serveSites();
    case "forget":
      return forget(dir);
    case "uninstall":
      return uninstall(dir);
    case "service":
      if (args[0] === "install") {
        await installService(dir);
        // So a status right after says how it is, not how it was a moment before it started.
        for (let i = 0; i < 40 && !(await isRunning(dir)); i++) await sleep(250);
        return;
      }
      if (args[0] === "remove") return removeService();
      throw new Error("service install, or service remove");
    default:
      throw new Error(`no command ${command}\n\n${USAGE}`);
  }
}

type State = { connected: boolean; at: string };

/** What the client last wrote; undefined if it hasn't run. */
function lastState(dir: string): State | undefined {
  try {
    return JSON.parse(readFileSync(stateFile(dir), "utf8"));
  } catch {
    return undefined;
  }
}

/** Whether Meatspace is connected. */
async function connection(dir: string): Promise<string> {
  if (!(await isRunning(dir))) return "no: the client isn't running";
  const last = lastState(dir);
  if (!last)
    return "no: Meatspace hasn't connected yet. Its Admin, Hosts is where this machine is added, and says what's wrong";
  return last.connected ? `yes, since ${last.at}` : `no, since ${last.at}`;
}

/** Whether Sites are served, which they are while spaces here have any. */
const sitesState = ({ sitesListen }: ClientConfig) =>
  new Promise<string>((resolve) => {
    const socket = connect(addressOf(sitesListen));
    socket.setTimeout(2000, () => socket.destroy(new Error("no answer")));
    socket.once("connect", () => {
      socket.destroy();
      resolve(`at http://${sitesListen}`);
    });
    socket.once("error", () => resolve(`none now (they'd be at http://${sitesListen})`));
  });

main(process.argv.slice(2)).catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
