import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultHcSocket } from "../herdr-core/client";
import { stopCoreUnits } from "./stop-core";

/** Whether `hc` (herdr-core) is installed here. */
export function hasHc(): boolean {
  try {
    execFileSync("hc", ["--help"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * A private herdr-core for tests and QA: its own session and state folder, so nothing touches the
 * user's live core or its terminals.
 */
export class IsolatedCore {
  readonly dir = mkdtempSync(join(tmpdir(), "meatspace-hc-"));
  readonly env: NodeJS.ProcessEnv;
  readonly socket: string;

  constructor(session = `meatspace-test-${process.pid}`) {
    const env = { ...process.env, HC_SOCKET: "", HC_SESSION: session, XDG_STATE_HOME: join(this.dir, "state") };
    this.socket = defaultHcSocket(env, process.getuid?.() ?? 0);
    this.env = { ...env, HC_SOCKET: this.socket };
  }

  hc(...args: string[]): string {
    return execFileSync("hc", args, { env: this.env, encoding: "utf8" });
  }

  start() {
    this.hc("server", "start");
  }

  stop() {
    stopCoreUnits(this.env.HC_SESSION ?? "", this.env);
    rmSync(this.dir, { recursive: true, force: true });
  }
}
