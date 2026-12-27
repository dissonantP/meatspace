import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";

/** A tool call of an agent's, for what runs within it. */
export type CurrentCall = {
  /** The server's own: the same when the call comes again to a server that took over. */
  readonly id: string;
  /** The machine its agent runs on. */
  readonly host: string;
  /** What the agent sent, before this server's version of the tool read it. */
  readonly params: unknown;
  /** Aborted when the agent doesn't wait for it any more. */
  readonly signal: AbortSignal;
  /** Runs `then` once the agent has the answer; never, if it stops waiting for it. */
  onceAnswered(then: () => void): void;
};

const current = new AsyncLocalStorage<CurrentCall>();

/** The tool call this runs in, if any. */
export const currentCall = () => current.getStore();

/** Runs `run`, and all it starts, as that call. */
export const asCall = <T>(call: CurrentCall, run: () => T) => current.run(call, run);

/**
 * How something remembers it told an agent: runs `told` once it has. Passed along rather than looked up, as what an
 * agent's call starts may tell another agent something.
 */
export type Once = (told: () => void) => void;

/**
 * For what an answer tells an agent once: runs `told` when the agent has the answer of the tool call this runs in, or
 * at once outside one.
 */
export function onceAnswered(told: () => void) {
  const call = currentCall();
  if (call) call.onceAnswered(told);
  else told();
}

/** The server's id for a machine's call: a machine can't pick one that's another's. */
export function callId(host: string, call: string) {
  const hex = createHash("sha256")
    .update(JSON.stringify([host, call]))
    .digest("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-");
}
