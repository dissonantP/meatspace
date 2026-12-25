import { unwatchFile, watchFile } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { RefusedError } from "../machines/handshake";
import { identityOf } from "../machines/keys";
import { clientApp } from "./app";
import { type ClientConfig, configFile, loadClientConfig } from "./config";
import { serveOnce } from "./connect";

const FIRST_WAIT_MS = 1000;
const LONGEST_WAIT_MS = 30_000;
const LOOK_AT_CONFIG_MS = 1000;
/** How long a new pairing may take to be written here, after the server has stopped knowing the old key. */
const PAIRED_ANEW_MS = 3000;

export type RunOptions = {
  log?: (line: string) => void;
  /** Called with whether it's connected, on every change, and why not. */
  onState?: (connected: boolean, error?: string) => void;
  signal?: AbortSignal;
};

/**
 * Stays connected to the server until `signal` aborts, whatever happens to the connection. A change to the config takes
 * effect at once. Returns only if stopped, unpaired, or told by the server that this machine was removed there.
 */
export async function run(
  dir: string,
  { log = console.log, onState = () => undefined, signal }: RunOptions = {},
): Promise<void> {
  if (!loadClientConfig(dir))
    throw new Error("this machine isn't paired yet: get a command from Meatspace's Admin page");
  for (;;) {
    const config = loadClientConfig(dir);
    if (!config) return log("this machine was unpaired");
    const changed = new AbortController();
    const look = () => {
      try {
        if (!isDeepStrictEqual(loadClientConfig(dir), config)) changed.abort();
      } catch (e) {
        // Edited by hand, or halfway through that: what was set before still holds.
        log(`${configFile(dir)} can't be used, so nothing in it has changed yet: ${(e as Error).message}`);
      }
    };
    watchFile(configFile(dir), { interval: LOOK_AT_CONFIG_MS }, look);
    const stop = AbortSignal.any([changed.signal, ...(signal ? [signal] : [])]);
    try {
      const removed = await stayConnected(config, { log, onState, signal: stop });
      if (removed || signal?.aborted) return;
    } finally {
      unwatchFile(configFile(dir), look);
    }
  }
}

/** Connects, and connects again a little later each time, up to half a minute, until `signal` aborts; true if the machine was removed. */
async function stayConnected(config: ClientConfig, { log, onState, signal }: Required<RunOptions>): Promise<boolean> {
  const identity = identityOf(config.key);
  const app = clientApp(config);
  let wait = FIRST_WAIT_MS;
  let said = "";
  while (!signal.aborted) {
    let problem = "the connection ended";
    let since = Number.POSITIVE_INFINITY;
    const onConnected = () => {
      since = Date.now();
      said = "";
      log(`connected to ${config.server} as ${config.name}`);
      onState(true);
    };
    try {
      await serveOnce(config.server, identity, config.serverKey, app.fetch, onConnected, signal);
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
