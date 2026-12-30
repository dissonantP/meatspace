import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { LoosestMode } from "@meatspace/shared";
import { runningVersion } from "../agents/holder/places";
import { claudeAccounts } from "../claude-accounts/here";
import { writeJsonFile } from "../json-file";
import { agentsApart } from "./agents";
import { claudeFolder } from "./app";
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
import { agentsStarter, hasNoServiceManager, isInstalled, startClient, takeStartEnv } from "./detached";
import { removeOldVersions, uninstall } from "./install";
import { meatspaceFolder, meatspaceHere } from "./local-meatspace";
import { moveSource } from "./move-source";
import { RELEASE } from "./release";
import { run } from "./run";
import { agentsFolder, agentsProgram, clientProgram, installService, removeService, serviceState } from "./service";
import { askToRemove, askToTake, keptFolder, removed, removeFile, removeShared, takeFile } from "./shared-instructions";
import { serveSites } from "./sites-process";
import { attach, isRunning } from "./socket";

// The Meatspace client: what a Meatspace on another machine works with on this one.

const USAGE = `meatspace-client: lets a Meatspace on another machine work on this one

  status              whether Meatspace is connected, and what's allowed here
  folders [<folder>]...
                      the folders spaces here may use, or a new list of them
  terminals on|off    allow terminals and scheduled commands here, or not
  claude-accounts on|off
                      let Meatspace set which Claude account this machine is on: the one Meatspace's own
                      machine is on, or one logged in to here (off at first). Your own login here is kept, and
                      off puts it back. Claude sessions you start yourself here use that account too
  meatspace [<config folder>]
                      where a Meatspace on this machine keeps its settings, if not in the usual place
  meatspace-link on|off
                      let the Meatspace this machine belongs to see that one's spaces and message their agents (on at
                      first; terminals off keeps it out too)
  loosest-mode ask|accept-edits|auto|bypass
                      the loosest permission mode agents here may be put in (auto at first);
                      changing it ends the agents running here, whose sessions go on when next used
  shared-instructions on|off
                      let Meatspace keep your instructions, skills, roles and output styles here the same as on its own
                      machine (off at first). Whoever controls Meatspace can then also steer the Claude
                      sessions you start yourself here. Files of this machine's own stay as they are;
                      if ~/.claude is a git repo, don't update these files with git any more
  shared-instructions take
                      turns it on and replaces this machine's differing versions with the shared ones,
                      keeping copies
  shared-instructions remove
                      turns it off and removes the files it wrote (uninstall leaves them)
  shared-code on|off  with shared instructions on, let Meatspace keep hooks and workflows here too (off at first).
                      These run code: whoever controls Meatspace's machine can then run anything on this one, as
                      you. Off removes the ones it wrote
  sites-listen <address>:<port>
                      where Sites are served on this machine, for its web server to pass on
                      (127.0.0.1:8466 at first): one of its addresses, never all
  forget              let another Meatspace have this machine: it belongs to the first that
                      connected, which can't have it again for ten minutes. Ends what runs here
  uninstall           take the client off this machine, with its settings

Used by the installer, the service and Meatspace itself:

  setup [--folder <folder>]... [--terminals | --no-terminals] [--claude-accounts]
                      what's allowed here at first: the folders given, or ~/meatspace
  service install|remove
                      start it with this account and keep it running, or stop that
  run [--agents-apart]
                      what the service runs; the agents are then a service of their own
  sites               what serves the Sites, started by the above
  attach              what Meatspace starts here, over SSH say, to reach it
  move-source         reads what a space's move copies from here, over your own SSH`;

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
      "claude-accounts": { type: "boolean" },
      "agents-apart": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const [command, ...args] = positionals;
  const dir = clientDir();
  if (values.help || !command) return console.log(USAGE);
  switch (command) {
    case "attach":
      // With no service manager nothing else starts it, after the machine did, say.
      if (hasNoServiceManager() && isInstalled(dir)) {
        takeStartEnv(dir);
        await startClient(dir, clientProgram());
      }
      await attach(dir);
      // Its stdin may stay open for as long as the connection to this machine does.
      process.exit();
      break;
    case "move-source":
      return moveSource(dir, settings(dir).folders);
    case "setup": {
      const old = loadClientConfig(dir);
      if (!values.folder && !old) mkdirSync(join(homedir(), "meatspace"), { recursive: true });
      const folders = realFolders(values.folder ?? old?.folders ?? [join(homedir(), "meatspace")]);
      const terminals = !values["no-terminals"] && (values.terminals ?? old?.terminals ?? true);
      // Setup doesn't newly put an account that runs a Meatspace on the shared login: `claude-accounts on` does.
      const runsOne = meatspaceFolder(old?.meatspace) !== undefined;
      if (values["claude-accounts"] && runsOne && !old?.claudeAccounts)
        console.log("A Meatspace runs on this account, so Claude here stays on its own login.");
      const accounts = values["claude-accounts"] && !runsOne && { claudeAccounts: true };
      return saveClientConfig(dir, { ...old, folders, terminals, ...accounts });
    }
    case "run": {
      takeStartEnv(dir);
      const stop = new AbortController();
      for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(s, () => stop.abort());
      let tidy = !BUILD;
      const onState = (connected: boolean) => {
        writeJsonFile(stateFile(dir), { connected, at: new Date().toISOString() } satisfies State);
        if (tidy || !connected) return;
        // Once it works, and is known to be the only one that runs.
        tidy = true;
        try {
          removeOldVersions(runningVersion(agentsFolder(dir)));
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
      const folder = agentsFolder(dir);
      const start = hasNoServiceManager() ? agentsStarter(folder, agentsProgram()) : undefined;
      const agents = values["agents-apart"] ? agentsApart(folder, agentsProgram(), undefined, start) : undefined;
      return run(dir, { signal: stop.signal, onState, agents });
    }
    case "status": {
      const config = loadClientConfig(dir);
      if (!config) return console.log("not set up");
      console.log(`connected: ${await connection(dir)}`);
      console.log(`folders:   ${config.folders.join(", ")}`);
      console.log(`terminals: ${config.terminals ? "on" : "off"}`);
      console.log(`loosest:   ${nameOfMode(config.loosestMode)}`);
      const here = await meatspaceHere(config);
      if (here) console.log(`Meatspace: ${linkState(config, here)}`);
      console.log(`accounts:  ${config.claudeAccounts ? "set by Meatspace" : "off"}`);
      console.log(`sharing:   ${config.sharedInstructions ? "instructions, skills, roles and output styles" : "off"}`);
      console.log(`code:      ${config.sharedCode ? "hooks and workflows too" : "no hooks or workflows"}`);
      console.log(`Sites:     ${await sitesState(config)}`);
      const without = hasNoServiceManager() ? " (no service manager: Meatspace starts it when it connects)" : "";
      console.log(`service:   ${serviceState(dir)}${without}`);
      const agents = serviceState(dir, "agents");
      console.log(`agents:    ${agents === "none" ? "end with the service" : `go on without it (${agents})`}`);
      return console.log(`release:   ${RELEASE}${BUILD ? ` (${BUILD})` : ", not an installed one"}`);
    }
    case "terminals":
      return saveClientConfig(dir, { ...settings(dir), terminals: isOn(command, args[0]) });
    case "claude-accounts": {
      const claudeAccounts = isOn(command, args[0]);
      saveClientConfig(dir, { ...settings(dir), claudeAccounts });
      if (!claudeAccounts) await giveBackLogin();
      return;
    }
    case "meatspace": {
      const config = settings(dir);
      const folder = args[0] && resolve(args[0]);
      // Named after setup, which couldn't know of it: its Claude login is its own from here on.
      if (folder) saveClientConfig(dir, { ...config, meatspace: folder, claudeAccounts: false });
      if (folder && config.claudeAccounts) await giveBackLogin();
      return console.log(meatspaceFolder(folder ?? config.meatspace) ?? "no Meatspace found on this machine");
    }
    case "meatspace-link":
      return saveClientConfig(dir, { ...settings(dir), meatspaceLink: isOn(command, args[0]) });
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
    case "shared-instructions": {
      const config = settings(dir);
      const share = (sharedInstructions: boolean) => {
        // A take that wasn't done yet mustn't happen when it's turned on again.
        if (!sharedInstructions) rmSync(takeFile(dir), { force: true });
        // Code off with it: nothing could take a hook back from here any more.
        saveClientConfig(dir, {
          ...config,
          sharedInstructions,
          sharedCode: sharedInstructions && config.sharedCode,
        });
      };
      switch (args[0]) {
        case "on":
        case "off":
          if (args[0] === "on") {
            rmSync(removeFile(dir), { force: true });
            return share(true);
          }
          share(false);
          return removeSharedCode(dir);
        case "take":
          rmSync(removeFile(dir), { force: true });
          askToTake(dir);
          share(true);
          return console.log(`Copies of what gets replaced go to ${keptFolder(dir)}`);
        case "remove": {
          share(false);
          let changed: string[] | undefined;
          if (await isRunning(dir)) {
            askToRemove(dir);
            changed = await removed(dir);
            if (!changed) return console.log("Sharing is off. The running client hasn't removed the files yet.");
          } else changed = removeShared({ claudeDir: claudeFolder(), dir });
          if (changed.length) console.log(`Changed here, so left as they are:\n${changed.join("\n")}`);
          if (existsSync(keptFolder(dir))) console.log(`Copies of what it had replaced are in ${keptFolder(dir)}`);
          return;
        }
        default:
          throw new Error("shared-instructions on, off, take or remove");
      }
    }
    case "shared-code": {
      const config = settings(dir);
      const sharedCode = isOn(command, args[0]);
      if (sharedCode && !config.sharedInstructions) throw new Error("run shared-instructions on first");
      saveClientConfig(dir, { ...config, sharedCode });
      if (sharedCode) rmSync(removeFile(dir), { force: true });
      else await removeSharedCode(dir);
      return;
    }
    case "sites-listen":
      return saveClientConfig(dir, { ...settings(dir), sitesListen: args[0] ?? "" });
    case "sites":
      return serveSites();
    case "forget": {
      // What the next one sends isn't to be taken because the last one's was.
      const config = loadClientConfig(dir);
      if (config)
        saveClientConfig(dir, { ...config, sharedInstructions: false, sharedCode: false, claudeAccounts: false });
      rmSync(takeFile(dir), { force: true });
      await removeSharedCode(dir);
      await giveBackLogin();
      return forget(dir);
    }
    case "uninstall":
      return uninstall(dir);
    case "service":
      if (args[0] === "install") {
        await installService(dir);
        // So a status right after says how it is, not how it was a moment before it started.
        for (let i = 0; i < 40 && !(await isRunning(dir)); i++) await sleep(250);
        return;
      }
      if (args[0] === "remove") return removeService(dir);
      throw new Error("service install, or service remove");
    default:
      throw new Error(`no command ${command}\n\n${USAGE}`);
  }
}

/** How the Meatspace on this machine stands to the one this client works for, and why if it can't be linked to. */
function linkState({ meatspace, meatspaceLink, terminals }: ClientConfig, here: "reachable" | "unreachable") {
  const folder = meatspaceFolder(meatspace);
  if (here === "reachable") return `one runs here (${folder}), and can be linked to`;
  if (!meatspaceLink) return "one runs here; linking is off (meatspace-link on)";
  if (!terminals) return "one runs here; linking is off while terminals are";
  return `one runs here, but doesn't answer at ${folder}: it has to be running, and up to date`;
}

/** Claude here back on this machine's own login, if Meatspace gave it another. */
async function giveBackLogin() {
  if ((await claudeAccounts().giveBack()) === "gave-back") console.log("Claude here is on its own login again.");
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
    return "no: Meatspace hasn't connected yet. Its Admin, Ephemeral environments, under Other machines, is where this machine is added, and says what's wrong";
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

/** Takes the shared hooks and workflows off this machine, by the running client if there is one. */
async function removeSharedCode(dir: string) {
  let changed: string[] | undefined;
  if (await isRunning(dir)) {
    askToRemove(dir, { code: true });
    changed = await removed(dir);
    if (!changed) return console.log("The running client hasn't removed the hooks and workflows yet.");
  } else changed = removeShared({ claudeDir: claudeFolder(), dir }, { code: true });
  if (changed.length) console.log(`Changed here, so left as they are:\n${changed.join("\n")}`);
}

main(process.argv.slice(2)).catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
