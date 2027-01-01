import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { TerminalsUnavailableError } from "../backend";

const NOT_INSTALLED =
  "Terminals need herdr-core, which isn't installed on the machine Meatspace runs on. Run this there, then try again:\ncurl -fsSL https://releases.herdr.dev/core/install.sh | sh";
const START_MS = 20_000;

/** `hc` where its installer puts it, which a service's PATH may not have, or else on the PATH. */
function findHc(home: string, path: string): string | undefined {
  const dirs = [join(home, ".local/bin"), ...path.split(delimiter).filter(isAbsolute)];
  return dirs
    .map((dir) => join(dir, "hc"))
    .find((file) => {
      try {
        accessSync(file, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

/** What `hc` said went wrong: its last line, which is JSON when it isn't writing to a terminal. */
function reason(stderr: string): string {
  const last = stderr.trim().split("\n").at(-1) ?? "";
  try {
    // One line: the tab takes what follows a line break for a command to run.
    return JSON.parse(last).error.message.replace(/\s+/g, " ") || last;
  } catch {
    return last;
  }
}

/** `hc server start`, done when it exits: a core it leaves behind may hold its stderr open. */
function run(hc: string, env: NodeJS.ProcessEnv, cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(hc, ["server", "start"], {
      env,
      cwd,
      timeout: START_MS,
      killSignal: "SIGKILL",
      stdio: ["ignore", "ignore", "pipe"],
    });
    let said = "";
    child.stderr.on("data", (chunk: Buffer) => {
      said = (said + chunk).slice(-4000);
    });
    const failed = (why: string) => reject(new TerminalsUnavailableError(`herdr-core didn't start: ${why}`));
    child.once("error", (e) => failed(e.message));
    child.once("exit", (code, signal) => {
      // What it said may still be on the way.
      const done = () => {
        clearTimeout(late);
        child.stderr.destroy();
        if (code === 0) resolve();
        else failed(reason(said) || (signal ? "it took too long" : `\`hc server start\` ended with ${code}`));
      };
      const late = setTimeout(done, 500);
      if (child.stderr.closed) done();
      else child.stderr.once("close", done);
    });
  });
}

/**
 * Starts herdr-core, once however many ask at the same time. It puts itself in a service of its own (a systemd user
 * unit, or a launchd job), so its shells go on when this server restarts.
 */
export function hcStarter(env: NodeJS.ProcessEnv = process.env, home = homedir()): () => Promise<void> {
  let starting: Promise<void> | undefined;
  const start = async () => {
    const hc = findHc(home, env.PATH ?? "");
    if (!hc) throw new TerminalsUnavailableError(NOT_INSTALLED);
    // The core, and so its shells, would keep this server's own settings.
    const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !/^MEAT(SPACE|STICK)_/.test(name)));
    await run(hc, clean, home);
  };
  return () => {
    starting ??= start().finally(() => {
      starting = undefined;
    });
    return starting;
  };
}
