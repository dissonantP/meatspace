import type { AgentCliId, Terminal } from "@meatspace/shared";

// The one seam to whatever holds the shells (herdr-core today, see herdr-core/backend.ts).
// Everything above it, the HTTP API and the WebSocket included, depends on this file only;
// main.ts picks the implementation.

/** A live view of one terminal: what to type into it, how to resize it, and how to leave. */
export interface TerminalStream {
  /** Raw input bytes, as typed. Queued until the stream is open. */
  write(bytes: Uint8Array): void;
  /** Make this viewer's size the terminal's. */
  resize(cols: number, rows: number): void;
  close(): void;
}

/** Who hears the terminal's output (raw VT bytes). `onClose` fires exactly once, for any reason. */
export interface AttachOptions {
  /** Every attach starts with a full paint of the current screen, so a reattach restores it. */
  onData(bytes: Uint8Array): void;
  /** `ended`: the terminal itself finished; otherwise the stream failed and may be re-attached. */
  onClose(reason: string, ended: boolean): void;
}

/** A request the backend refuses for a reason the caller can act on (a taken name, a missing folder). */
export class TerminalRequestError extends Error {}

/** There's nothing to hold shells here; the message says why, for the user. */
export class TerminalsUnavailableError extends Error {}

export type SpawnOptions = {
  spaceId: string;
  name?: string;
  cwd: string;
  /** The program that runs the shell on another host, `cwd` being its folder there. */
  remote?: { argv: string[] };
  /** The machine whose client holds the terminal, and the login it runs instead of a shell. */
  machine?: { name: string; login?: AgentCliId; addAccount?: true };
};

export interface TerminalBackend {
  /**
   * Start a shell in a space, in `cwd` here, or on another host (see SpawnOptions). Rejects with TerminalRequestError when the request can't be met.
   */
  spawn(opts: SpawnOptions): Promise<Terminal>;
  /** Give one of this app's terminals a new name; false when there is no such terminal. */
  rename(id: string, name: string): Promise<boolean>;
  /** Every live terminal this app started, or the space's; with `others`, of the other machines only those are asked. */
  list(spaceId?: string, opts?: { others?: string[] }): Promise<Terminal[]>;
  /** One of this app's live terminals, or null. */
  get(id: string): Promise<Terminal | null>;
  /**
   * Attach to one of this app's terminals; any other id closes the stream at once (`ended`).
   * Attaching alone changes nothing on the terminal.
   */
  attach(id: string, opts: AttachOptions): TerminalStream;
  /** End one of this app's shells; false when there is no such terminal. */
  kill(id: string): Promise<boolean>;
}
