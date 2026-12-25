import { z } from "zod";
import { BUILD } from "./build";
import type { ClientConfig } from "./config";
import { getUpdate, update } from "./install";
import { RELEASE } from "./release";

const LOOK_MS = 10 * 60_000;
/** After one that failed, as each try can fetch a lot. */
const AGAIN_MS = 60 * 60_000;

type Options = {
  config: () => ClientConfig;
  /** Whether nothing runs here that an update would end. */
  idle: () => boolean;
  log: (line: string) => void;
  /** Tests give their own. */
  steps?: { installed: boolean; get: typeof getUpdate; use: typeof update };
};

/** One look for an update, which is taken if this machine's owner turned that on and nothing runs here. */
export async function lookForUpdate({
  config,
  idle,
  log,
  steps = { installed: !!BUILD, get: getUpdate, use: update },
}: Options) {
  const { autoUpdate, server } = config();
  if (!autoUpdate || !steps.installed || !idle()) return;
  const res = await fetch(`${server}/machines/release`, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${server} answered ${res.status}`);
  const { release } = z.object({ release: z.number().int() }).parse(await res.json());
  if (release === RELEASE) return;
  log(`updating to release ${release}`);
  // Beside the one that runs, which can take minutes.
  await steps.get(server);
  // Turned off, or started something meanwhile: at another look, when most of it is there already.
  if (config().autoUpdate && idle()) await steps.use(server);
}

/** Looks for an update now and then, until `signal` aborts. This machine asks; the server can't start one. */
export function lookForUpdates(options: Options, signal: AbortSignal) {
  let timer: NodeJS.Timeout;
  const lookIn = (ms: number) => {
    timer = setTimeout(look, ms);
  };
  const look = async () => {
    let next = LOOK_MS;
    try {
      await lookForUpdate(options);
    } catch (e) {
      // The update ends this client, and what it runs with it.
      if (signal.aborted) return;
      options.log(`couldn't update: ${(e as Error).message}`);
      next = AGAIN_MS;
    }
    if (!signal.aborted) lookIn(next);
  };
  lookIn(LOOK_MS);
  signal.addEventListener("abort", () => clearTimeout(timer));
}
