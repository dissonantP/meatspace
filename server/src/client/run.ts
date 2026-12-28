import type { ChildProcess } from "node:child_process";
import { chmodSync, existsSync, unwatchFile, watchFile } from "node:fs";
import type { Socket } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { claudeAccounts } from "../claude-accounts/here";
import { takeLock } from "../lock";
import { hearHost, PROTOCOL, sayClient } from "../machines/hello";
import { answer } from "../machines/link";
import { type AgentsHere, AgentsInHere } from "./agents";
import { agentStarters, claudeFolder, clientApp, clientRecords } from "./app";
import { Commands } from "./commands";
import { configFile, keepOwner, loadClientConfig, mayHave, ownerFile, ownerOf } from "./config";
import { HeldAgents } from "./held-agents";
import { RELEASE } from "./release";
import { removeFile, removeIfAsked, takeFile } from "./shared-instructions";
import { ClientSites } from "./sites";
import { listen } from "./socket";
import { Terminals } from "./terminals";

const LOOK_AT_CONFIG_MS = 1000;
/** How long whoever connects gets to say who it is. */
const HELLO_MS = 30_000;

export type RunOptions = {
  log?: (line: string) => void;
  /** Called with whether Meatspace is connected, on every change. */
  onState?: (connected: boolean) => void;
  signal?: AbortSignal;
  /** What runs the agents, if it isn't this process. */
  agents?: AgentsHere | undefined;
  /** What the server may ask of them; tests have their own. */
  starters?: typeof agentStarters;
  /** Starts the process that serves the Sites; tests have one of their own. */
  startSites?: () => ChildProcess;
};

/**
 * Works for the Meatspace that connects, until `signal` aborts, whatever happens to the connection: agents, terminals
 * and Sites go on without it. A change to the config takes effect at once.
 */
export async function run(
  dir: string,
  {
    log = console.log,
    onState = () => undefined,
    signal,
    agents = new AgentsInHere(),
    starters = agentStarters,
    startSites,
  }: RunOptions = {},
): Promise<void> {
  const first = loadClientConfig(dir);
  if (!first) throw new Error("this machine isn't set up yet: get a command from Meatspace's Admin page");
  let current = first;
  chmodSync(dir, 0o700);
  const held = new HeldAgents(agents, { dir, config: () => current, starters: starters(() => current, dir), log });
  const endAgents = () => void held.end().catch((e: Error) => log(`the agents couldn't be ended: ${e.message}`));
  const terminals = new Terminals();
  const commands = new Commands();
  const records = clientRecords(() => current, dir);
  const stopAll = () => {
    held.close();
    terminals.stopAll();
    commands.stopAll();
  };
  const sites = new ClientSites(dir, () => current, log, startSites);
  /** The connection in use. */
  let used: Socket | undefined;
  /** Ends it, for Meatspace to come back and find what's changed. */
  const letGo = () => {
    if (!used) return;
    used.destroy();
    used = undefined;
    onState(false);
  };

  const serve = async (socket: Socket) => {
    socket.on("error", () => socket.destroy());
    const owner = ownerOf(dir);
    sayClient(socket, { protocol: PROTOCOL, release: RELEASE, ...(owner && { for: owner }) });
    const host = await hearHost(socket, HELLO_MS);
    // One that only looked whether a client runs, or can't use this one.
    if (!host) return;
    if (!mayHave(dir, host.id)) return log("a Meatspace was refused: this machine isn't its own");
    if (ownerOf(dir) === undefined) keepOwner(dir, host.id);
    // The one before may be half dead, and is the same Meatspace's.
    used?.destroy();
    used = socket;
    log("Meatspace is connected");
    onState(true);
    const app = clientApp(current, { held, terminals, commands, records, sites, dir });
    await answer(socket, app.fetch);
    if (used !== socket) return;
    used = undefined;
    log("Meatspace's connection ended");
    onState(false);
  };

  // Two that start at once would each take the other's socket for one that was left over.
  const unlock = takeLock(dir, "client");
  if (!unlock) throw new Error("the client is already running here");
  const close = await listen(dir, (socket) => {
    serve(socket)
      .catch((e) => log(`a connection was dropped: ${(e as Error).message}`))
      .finally(() => socket.destroy());
  }).catch((e: unknown) => {
    unlock();
    throw e;
  });
  // However the client ends, its terminals and the agents it runs itself end with it, as the Sites' process does by itself.
  process.on("exit", stopAll);
  /** Its owner no longer lets Meatspace say which account Claude here is on: a login it gave goes. */
  const giveBack = () => {
    if (current.claudeAccounts) return;
    void claudeAccounts()
      .giveBack()
      .then(() => records.accountChanged())
      .catch((e) => log(`this machine's own Claude login isn't back yet: ${(e as Error).message}`));
  };
  const look = () => {
    try {
      const config = loadClientConfig(dir) ?? current;
      if (isDeepStrictEqual(config, current)) return;
      if (!config.terminals) {
        terminals.stopAll();
        commands.stopAll();
      }
      // Sessions there are may be in a mode it no longer allows; they load again in one it does.
      const tightened = config.loosestMode !== current.loosestMode;
      current = config;
      giveBack();
      if (tightened) endAgents();
      sites.update();
      letGo();
    } catch (e) {
      // Edited by hand, or halfway through that: what was set before still holds.
      log(`nothing it says has changed yet: ${(e as Error).message}`);
    }
  };
  let owner: string | undefined;
  const lookAtOwner = () => {
    let now: string | undefined;
    try {
      now = ownerOf(dir);
    } catch {
      return;
    }
    if (owner !== undefined && now !== owner) {
      // What the one before left here isn't the next one's.
      terminals.stopAll();
      commands.stopAll();
      endAgents();
      sites.clear();
      letGo();
    }
    owner = now;
  };
  /** The owner asked for the shared versions: Meatspace is to come back and send them. */
  const lookAtTake = () => {
    if (existsSync(takeFile(dir))) letGo();
  };
  /** The owner asked for what was written to be removed. */
  const lookAtRemove = () => {
    try {
      removeIfAsked({ claudeDir: claudeFolder(), dir });
    } catch (e) {
      log(`couldn't remove what was shared: ${(e as Error).message}`);
    }
  };
  try {
    owner = ownerOf(dir);
    // Only now that it's known to be the one client here; and not what a Meatspace left that has gone meanwhile.
    if (owner === undefined) sites.clear();
    else sites.update();
    watchFile(configFile(dir), { interval: LOOK_AT_CONFIG_MS }, look);
    watchFile(ownerFile(dir), { interval: LOOK_AT_CONFIG_MS }, lookAtOwner);
    watchFile(takeFile(dir), { interval: LOOK_AT_CONFIG_MS }, lookAtTake);
    watchFile(removeFile(dir), { interval: LOOK_AT_CONFIG_MS }, lookAtRemove);
    // In turn with whoever attaches.
    void held.start().catch((e: Error) => log(`what runs the agents: ${e.message}`));
    // Asked for while no client was looking.
    lookAtRemove();
    giveBack();
    if (!signal) await new Promise(() => undefined);
    else if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
  } finally {
    unwatchFile(configFile(dir), look);
    unwatchFile(ownerFile(dir), lookAtOwner);
    unwatchFile(takeFile(dir), lookAtTake);
    unwatchFile(removeFile(dir), lookAtRemove);
    letGo();
    close();
    await held.makeWay().catch((e: Error) => log(`the agents couldn't be ended: ${e.message}`));
    stopAll();
    sites.stop();
    process.off("exit", stopAll);
    unlock();
    onState(false);
  }
}
