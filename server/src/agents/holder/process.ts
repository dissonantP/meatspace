import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { HostError } from "../host-error";

/** How to start the agent process; `env` replaces ours. */
export type AgentCommand = { command: string; args: string[]; env?: NodeJS.ProcessEnv };

/** The machine an agent ran on came back without it: its client, or the machine, was restarted. */
export class AgentLostError extends HostError {}

/** A running agent process, wherever it runs: what the holder (./holder.ts) speaks ACP with. */
export interface AgentProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  once(event: "error", listener: (e: Error) => void): unknown;
  once(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
  /** Ends it, with whatever it started. */
  stop(): void;
  /** While it's out of reach: resolves once it's back, or has ended. Only one on another machine has it. */
  settled?(): Promise<void>;
}

/** Runs `command` on this machine (which may be an ssh to another), in a process group of its own, so stopping it takes down the agent's processes too. */
export function spawnAgent({ command, args, env }: AgentCommand): AgentProcess {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], detached: true, env });
  return Object.assign(child, {
    stop() {
      try {
        if (child.pid) process.kill(-child.pid, "SIGTERM");
      } catch {
        // Already gone.
      }
    },
  });
}
