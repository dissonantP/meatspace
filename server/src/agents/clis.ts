import { AGENT_CLIS, type AgentCliId, type AgentCliStatus, isReady, readyOr } from "@meatspace/shared";
import type { HostWork } from "../hosts/work";
import { type CommandPrefix, runOnHost } from "./host-exec";

/** Finds the agent CLIs on `host`, whose `work` it is. */
export type DetectClis = (work: HostWork, host: string) => Promise<AgentCliStatus[]>;

type Probe = {
  /** Prints its version (the first number like 1.2.3 in what it prints); a shell that can't find it exits 127. */
  version: string;
  /** Exits 0 while it's logged in. */
  loginStatus: string;
  /** Whether that exit and output mean logged in. */
  loggedIn: (code: number | null, stdout: string) => boolean;
};

const PROBES: Record<AgentCliId, Probe> = {
  claude: {
    version: "claude --version",
    loginStatus: "claude auth status",
    loggedIn: (code, stdout) => code === 0 && parseLoggedIn(stdout),
  },
  codex: { version: "codex --version", loginStatus: "codex login status", loggedIn: (code) => code === 0 },
};

const parseLoggedIn = (stdout: string) => {
  try {
    return JSON.parse(stdout).loggedIn === true;
  } catch {
    return false;
  }
};

/**
 * Each agent CLI on the host `prefix` reaches (this machine with none), as ready, not logged in or
 * not found, by running its own version and login status commands there. Fails (HostError) if the
 * host can't be reached.
 */
export function detectClis(prefix: CommandPrefix = []): Promise<AgentCliStatus[]> {
  return Promise.all((Object.keys(AGENT_CLIS) as AgentCliId[]).map((id) => detect(prefix, id)));
}

async function detect(prefix: CommandPrefix, id: AgentCliId): Promise<AgentCliStatus> {
  const probe = PROBES[id];
  const found = await runOnHost(prefix, probe.version);
  const version = found.stdout.match(/\d+(\.\d+)+\S*/)?.[0];
  if (found.code !== 0 || !version) return { id, status: "not-found" };
  const login = await runOnHost(prefix, probe.loginStatus);
  return { id, status: probe.loggedIn(login.code, login.stdout) ? "ready" : "not-logged-in", version };
}

/** How long what was detected is kept for background work: a run doesn't probe the CLIs again. */
const DETECTED_FOR_MS = 60_000;

/**
 * Which CLI does background work (summaries, say): `chosen`, Claude if none is, unless it isn't ready and
 * another is.
 */
export function backgroundCli(detect = () => detectClis(), now = Date.now) {
  let cached: { at: number; clis: Promise<AgentCliStatus[]> } | undefined;
  return async (chosen: AgentCliId = "claude"): Promise<AgentCliId> => {
    if (!cached || now() - cached.at > DETECTED_FOR_MS) cached = { at: now(), clis: detect() };
    const ready = (await cached.clis).filter(isReady).map((c) => c.id);
    return readyOr(chosen, ready) as AgentCliId;
  };
}

/** The CLIs ready on this machine as last looked at, for what can't wait for a look; none before the first. */
export function readyClis(detect = () => detectClis()) {
  let ready: AgentCliId[] = [];
  return {
    get: () => ready,
    refresh: async () => {
      ready = (await detect()).filter(isReady).map((c) => c.id);
    },
  };
}
