import * as acp from "@agentclientprotocol/sdk";
import type { McpOperationContext, McpOutcome } from "@agentclientprotocol/sdk/unstable";
import type { AgentCliId } from "@meatspace/shared";
import type { EnvChange } from "./adapters";
import { AgentLostError } from "./process";

/**
 * What the server and the holder (./holder.ts) say to each other. All of it is plain JSON, as the holder may be a
 * process of its own (./remote.ts, ./serve.ts); nothing in it is Claude's or Codex's, or Meatspace's names for things.
 * A holder goes on while the server is replaced, so a server meets holders of versions before its own: what changes here
 * has to go by ./versions.ts.
 */

/**
 * Something the server has the holder do. `id` is the server's own; the end of every command names it. The holder does
 * it once, however often it comes. `refused`: why the machine it's on doesn't take it, which is what it then comes to.
 */
export type Command = { id: string; refused?: string } & CommandBody;
export type CommandBody =
  /** Runs a CLI's adapter; the command's id is the adapter's from then on. */
  | { type: "adapter_start"; cli: AgentCliId; clientCapabilities: acp.ClientCapabilities; env?: EnvChange }
  /** Ends an adapter, also one that's still starting, with all its sessions. */
  | { type: "adapter_stop"; adapter: string }
  /** A request of the adapter's own, about no session (Codex's login). */
  | { type: "adapter_request"; adapter: string; method: string; params: unknown }
  /** A new session. The tools it's to have are the `acp` servers in its `mcpServers`, each id used once. */
  | { type: "start"; adapter: string; params: acp.NewSessionRequest }
  | { type: "load"; adapter: string; params: acp.LoadSessionRequest }
  | ({ type: "close" } & InSession)
  /** `modes`: it's refused unless the session is in one of these. */
  | ({ type: "prompt"; prompt: acp.ContentBlock[]; modes?: AllowedModes } & InSession)
  /** Into the turn that's running; its outcome says whether one was. */
  | ({ type: "steer"; prompt: acp.ContentBlock[]; modes?: AllowedModes } & InSession)
  | ({ type: "cancel" } & InSession)
  | ({ type: "set_mode"; modeId: string } & InSession)
  | ({ type: "set_option"; configId: string; value: string } & InSession)
  /** Only the first answer to a request counts; one to a request that's gone, or that doesn't fit it, does nothing. */
  | { type: "answer"; session: string; request: string; answer: RequestAnswer }
  /** What a tool says while it works (MCP's own notifications), and its answer. */
  | { type: "tool_notify"; call: string; method: string; params?: Record<string, unknown> | null }
  | { type: "tool_answer"; call: string; outcome: McpOutcome | { failed: WireError } };
type InSession = { adapter: string; session: string };

/** Permission modes, by the agent's own names for them. */
export type AllowedModes = string[] | "any";

export type RequestAnswer = acp.RequestPermissionResponse | acp.CreateElicitationResponse;

/** What the agent waits for the user on. */
export type AgentRequest =
  | { kind: "permission"; params: acp.RequestPermissionRequest }
  | { kind: "question"; params: acp.CreateElicitationRequest };

/** What a command came to. */
export type Outcome = { result: unknown } | { error: WireError };

/** Something that happened in a session. `n` counts from 1 for each session, on through a close and a load. */
export type SessionEvent = { session: string; adapter: string; n: number } & SessionHappening;
export type SessionHappening =
  /** An ACP update as it came; `replay` if it's of what a load brings back. */
  | { type: "update"; update: acp.SessionNotification; replay?: true }
  /** `request` is the holder's own random id. */
  | ({ type: "request"; request: string } & AgentRequest)
  | { type: "answered"; request: string; answer: RequestAnswer }
  /** The agent doesn't wait for it any more. */
  | { type: "withdrawn"; request: string }
  /** A command in the session is done: a prompt's is the turn's end. */
  | ({ type: "done" } & Done)
  /** Its adapter is gone, and what was open in the session with it. */
  | { type: "gone"; reason: string; lost?: true };

/** The end of a command. */
export type Done = { command: string; kind: Command["type"]; outcome: Outcome };

/** What the holder tells the attached server, in order. Only events are kept until they're confirmed. */
export type HolderMessage =
  | { type: "event"; event: SessionEvent }
  /** A command that belongs to no loaded session is done. */
  | ({ type: "done" } & Done)
  /** An adapter ended by itself; `events` are its sessions' `gone`, which come only here. */
  | { type: "adapter_gone"; adapter: string; reason: string; lost?: true; events: SessionEvent[] }
  /** How its process ended, which is known only later. */
  | { type: "adapter_exited"; adapter: string; status: ExitStatus }
  | ToolCall
  /**
   * A call ends with one of these: the agent was given its answer, or doesn't wait for one any more. It's said again to
   * a server that answers the call again, as one that was away didn't hear it.
   */
  | { type: "tool_answered"; call: string }
  | { type: "tool_call_gone"; call: string };

/** The agent calls a session's tools; `server` is the id they were given in `mcpServers`, `call` the holder's own. */
export type ToolCall = {
  type: "tool_call";
  call: string;
  server: string;
  context: Omit<McpOperationContext, "signal" | "notify">;
};

/** An agent process's exit code, or the signal that ended it. */
export type ExitStatus = { exitCode?: number; signal?: string };

/** What's there when a server attaches. */
export type Snapshot = {
  adapters: { adapter: string; cli: AgentCliId; ready: boolean }[];
  sessions: {
    session: string;
    adapter: string;
    /** The last number its events got. */
    n: number;
    /** The last of its events that isn't confirmed but was dropped, as too much was held. */
    dropped?: number;
    /** The agent's own name for it; not known if it never said. */
    mode?: string;
    /** The prompt it's on. */
    prompt?: string;
    /** It's being loaded still. */
    loading?: true;
    /** The ids its tools were given. */
    tools: string[];
    /** Every command in it that isn't done. */
    running: string[];
  }[];
  requests: ({ request: string; session: string } & AgentRequest)[];
  calls: ToolCall[];
};

/** What a server that attaches is told first. */
export type Attached = {
  readonly protocol: number;
  /** Who the holder is: a new one has another id, and none of the old one's sessions. */
  readonly holder: string;
  /** Its process. */
  readonly pid: number;
  /** A file beside the `node_modules` its adapters are in. */
  readonly packages: string;
  /** Counts the attaches. */
  readonly generation: number;
  readonly snapshot: Snapshot;
  /** The events not confirmed yet, by session, then number. */
  readonly events: SessionEvent[];
};

export type Attachment = Attached & {
  /** Does nothing once detached: the next server goes by what the holder has. */
  send(command: Command): void;
  /** The server needs none of the session's events up to `n` any more. */
  confirm(session: string, n: number): void;
  detach(): void;
};

/** What the server sends a holder that's another process: these two of an attachment's, in order. */
export type ToHolder = { command: Command } | { confirm: { session: string; n: number } };

export interface HolderInterface {
  /**
   * Fails while another server is attached. What `listener` hears comes after what this resolves with, though it may
   * hear it sooner. `lost` is called if the holder ends or lets go of this server by itself; nothing comes after it.
   * `backlog`: how much of what `listener` was given (in bytes) it still has, so that the agents wait once that's much.
   */
  attach(listener: (message: HolderMessage) => void, lost: () => void, backlog?: () => number): Promise<Attachment>;
}

/** An error in a form that can be sent, and made one again with its class. */
export type WireError = {
  message: string;
  /** An ACP error's. */
  code?: number;
  data?: unknown;
  /** The machine came back without the agent. */
  lost?: true;
};

export function toWire(e: unknown): WireError {
  if (e instanceof acp.RequestError)
    return { message: e.message, code: e.code, ...(e.data !== undefined && { data: e.data }) };
  if (e instanceof AgentLostError) return { message: e.message, lost: true };
  return { message: e instanceof Error ? e.message : String(e) };
}

export function fromWire({ message, code, data, lost }: WireError): Error {
  if (code !== undefined) return new acp.RequestError(code, message, data);
  return lost ? new AgentLostError(message) : new Error(message);
}
