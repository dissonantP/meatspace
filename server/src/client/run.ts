import { unwatchFile, watchFile } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { RefusedError } from "../machines/handshake";
import { identityOf } from "../machines/keys";
import { commandsRunning, stopCommands } from "../site/commands";
import { Agents } from "./agents";
import { agentStarters, clientApp, clientRecords } from "./app";
import { lookForUpdates } from "./auto-update";
import { type ClientConfig, configFile, loadClientConfig } from "./config";
import { serveOnce } from "./connect";
import { takeLock } from "./lock";
import { Terminals } from "./terminals";

const FIRST_WAIT_MS = 1000;
const LONGEST_WAIT_MS = 30_000;
const LOOK_AT_CONFIG_MS = 1000;
/** How long a new pairing may take to be written here, after the server has stopped knowing the old key. */
const PAIRED_ANEW_MS = 3000;
const TOO_OLD = "this client is too old for the server: run meatspace-client update";

export type RunOptions = {
  log?: (line: string) => void;
  /** Called with whether it's connected, on every change, and why not. */
  onState?: (connected: boolean, error?: string) => void;
  signal?: AbortSignal;
  /** What runs the agents; tests pass a fake one. */
  starters?: typeof agentStarters;
};

/**
 * Stays connected to the server until `signal` aborts, whatever happens to the connection. A change to the config takes
 * effect at once. Returns only if stopped, unpaired, or told by the server that this machine was removed there.
 */
export async function run(
  dir: string,
  { log = console.log, onState = () => undefined, signal, starters = agentStarters }: RunOptions = {},
): Promise<void> {
  let config = loadClientConfig(dir);
  if (!config) throw new Error("this machine isn't paired yet: get a command from Meatspace's Admin page");
  let current = config;
  // They go on through a change to the config, but belong to one pairing.
  const agents = new Agents(starters(() => current, dir));
  const terminals = new Terminals();
  const records = clientRecords(() => current, dir);
  // However the client ends, its agents, terminals and commands end with it.
  const stopAll = () => {
    agents.stopAll();
    terminals.stopAll();
    stopCommands();
  };
  const unlock = await takeLock(dir);
  process.on("exit", stopAll);
  const over = new AbortController();
  // While it's too old the server uses nothing here, nor can it end what it left open.
  let tooOld = false;
  const idle = () => tooOld || !(agents.openSessions || terminals.count || commandsRunning());
  const tell = (connected: boolean, error?: string) => {
    tooOld = error === TOO_OLD;
    onState(connected, error);
  };
  lookForUpdates({ config: () => current, idle, log }, AbortSignal.any([over.signal, ...(signal ? [signal] : [])]));
  try {
    for (;;) {
      const changed = new AbortController();
      const look = () => {
        try {
          if (!isDeepStrictEqual(loadClientConfig(dir), current)) changed.abort();
        } catch (e) {
          // Edited by hand, or halfway through that: what was set before still holds.
          log(`nothing it says has changed yet: ${(e as Error).message}`);
        }
      };
      watchFile(configFile(dir), { interval: LOOK_AT_CONFIG_MS }, look);
      const stop = AbortSignal.any([changed.signal, ...(signal ? [signal] : [])]);
      try {
        const removed = await stayConnected(current, clientApp(current, agents, terminals, records), {
          log,
          onState: tell,
          signal: stop,
        });
        if (removed || signal?.aborted) return;
      } finally {
        unwatchFile(configFile(dir), look);
      }
      config = loadClientConfig(dir);
      if (!config) return log("this machine was unpaired");
      if (config.key !== current.key) stopAll();
      if (!config.terminals) terminals.stopAll();
      // Sessions there are may be in a mode it no longer allows; they load again in one it does.
      if (config.loosestMode !== current.loosestMode) agents.stopAll();
      current = config;
    }
  } finally {
    over.abort();
    stopAll();
    process.off("exit", stopAll);
    unlock();
  }
}

/** Connects, and connects again a little later each time, up to half a minute, until `signal` aborts; true if the machine was removed. */
async function stayConnected(
  config: ClientConfig,
  app: ReturnType<typeof clientApp>,
  { log, onState, signal }: Required<Omit<RunOptions, "starters">>,
): Promise<boolean> {
  const identity = identityOf(config.key);
  let wait = FIRST_WAIT_MS;
  let said = "";
  while (!signal.aborted) {
    let problem = "the connection ended";
    let since = Number.POSITIVE_INFINITY;
    let mustUpdate = false;
    const onConnected = (old: boolean) => {
      since = Date.now();
      said = "";
      mustUpdate = old;
      log(`connected to ${config.server} as ${config.name}${old ? `, but ${TOO_OLD}` : ""}`);
      onState(!old, old ? TOO_OLD : undefined);
    };
    const fetch = (req: Request) =>
      mustUpdate && new URL(req.url).pathname !== "/status" ? new Response(TOO_OLD, { status: 503 }) : app.fetch(req);
    try {
      await serveOnce(config.server, identity, config.serverKey, fetch, onConnected, signal);
    } catch (e) {
      problem = (e as Error).message;
      if (e instanceof RefusedError && e.reason === "unknown") {
        await sleep(PAIRED_ANEW_MS, signal);
        if (signal.aborted) return false;
        onState(false, problem);
        log(problem);
        return true;
      }
    }
    if (signal.aborted) break;
    onState(false, problem);
    // The same trouble is said once, not on every try.
    if (problem !== said) log(`${problem}; trying again`);
    said = problem;
    // One that ends as soon as it's made isn't a good connection: another client may be using this machine's key.
    if (Date.now() - since > LONGEST_WAIT_MS) wait = FIRST_WAIT_MS;
    // Spread out, so many machines don't all come back in the same moment.
    await sleep(wait * (0.5 + Math.random() / 2), signal);
    wait = Math.min(wait * 2, LONGEST_WAIT_MS);
  }
  return false;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
