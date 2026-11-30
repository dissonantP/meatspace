// Borrowed from AltanS/collie (MIT, Copyright (c) 2026 Altan Sarisin; full notice in
// third_party/collie-LICENSE), file bridge/mux/herdr-core/client.ts at commit
// 62e638c59770bb1ec58412732f59c102a717ede2, by way of herdr's packages/server (changes for herdr are
// marked "herdr:"). meatspace keeps only the calls its TerminalBackend needs.

import { existsSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import type { AttachOptions, TerminalStream } from "../backend";
import type { JsonObject, JsonValue } from "./json";

// ─────────────────────────────────────────────────────────────────────────────
// The herdr-core socket, the TRANSPORT. This is the only file that knows the core's method names
// and wire shapes; `backend.ts` next to it maps them onto meatspace's TerminalBackend.
//
// Wire facts that shape this file:
//
//  • **Plain mode is JSON-RPC 2.0, one message per line, and needs no `hello`.** So a call opens
//    one connection, writes one line and reads one answer.
//  • **Raw input goes through a FRAMED `terminal.attach`**: `terminal.keys` takes key names only.
//  • **The last active attached viewer sets the terminal's size**, and typing makes a viewer
//    active. So the attach names the terminal's OWN `cols` and `rows`, read on the same connection
//    a moment before, and merely attaching resizes nothing.
// ─────────────────────────────────────────────────────────────────────────────

/** Per-call wall-clock budget, when the target names none. */
export const DEFAULT_HC_TIMEOUT_MS = 5000;

/** The protocol generation this client speaks, sent in `hello`. */
export const HC_GENERATION = 1;

/** The largest DATA payload one frame carries here. The core takes up to 16 MiB. */
const MAX_FRAME_PAYLOAD = 1024 * 1024;

/** Frame kinds (HC_API.md § Transport, framed mode). */
const FRAME_DATA = 0;
const FRAME_CLOSE = 2;
const FRAME_RESIZE = 3;

/** A program's own OSC 7501 report. Words are the program's; nothing is translated. */
export interface WireStatus {
  /** `idle`, `working`, `done`, `blocked` or `error`. */
  readonly state: string;
  /** The program's own name for itself (`claude-code`). Empty when it named none. */
  readonly app: string;
  /** `permission`, `question` or `auth`, on `blocked` only. Empty otherwise. */
  readonly kind: string;
}

/** What runs in a terminal right now, as the OS has it. A process name, never an agent identity. */
export interface WireForeground {
  readonly name: string;
  readonly cwd: string;
  /** The leader's process id. Optional: an older core may omit it. */
  readonly pid?: number;
  /** The leader's command line. Optional: an older core may omit it. */
  readonly argv?: readonly string[];
}

/** One terminal record, read for the fields the adapter maps and no others. */
export interface WireTerminal {
  /** `t7` here, `machine/t7` for a terminal on an added machine. */
  readonly address: string;
  /** The name it was started with, or `""`. */
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  /** `live` or `finished`. */
  readonly state: string;
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  readonly title: string;
  readonly status: WireStatus | null;
  /** When `status.state` last changed (ms since the epoch), or `null` when the core gave none. */
  readonly statusMs: number | null;
  /** The terminal's turn counter (what `herdr.seen` is compared with), 0 when the core gave none. */
  readonly turn?: number;
  /** The terminal's own program's process id, or `null` when the core gave none. */
  readonly pid: number | null;
  readonly foreground: WireForeground | null;
  /** herdr: the terminal that started it (`t7`), or `""` for none. */
  readonly parent: string;
}

/** What {@link HcClient.runShell} is asked for. */
export interface RunShellRequest {
  readonly cwd?: string;
  readonly labels: Readonly<Record<string, string>>;
  /** herdr: run this program instead of the machine's shell. */
  readonly argv?: readonly string[];
  /** The hc name (1-32 of a-z 0-9 - _, unique among live terminals). */
  readonly name?: string;
}

/**
 * The core said no, with one of its stable error kinds (`data.kind`, HC_API.md § Transport).
 *
 * A transport failure is a plain `Error`; this subclass is the core's own answer, so the adapter can
 * tell "the core understood and refused" from "the core did not answer" without parsing prose.
 */
export class HcError extends Error {
  // herdr: a plain field instead of a parameter property (Node's type stripping runs this file).
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
    this.name = "HcError";
  }
}

/**
 * A call the core did not answer within the client's limit. The request had left: the core may still
 * be running it, and a write may still land (hc 0.1.14 holds a terminal's keys behind its slow
 * history reads, then delivers them). A plain `Error` subclass, so a caller that does not care reads it
 * as the transport failure it always was; the adapter's key path tells it apart.
 */
export class HcTimeout extends Error {
  constructor(method: string, timeoutMs: number) {
    super(`herdr-core ${method}: timed out after ${String(timeoutMs)}ms`);
    this.name = "HcTimeout";
  }
}

/**
 * The client socket an `hc` in this environment would dial, when the operator named none.
 *
 * The core's own rule (herdr-core docs/security.md § State and endpoints): `HC_SOCKET`, else
 * `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`, else `/run/user/<uid>/herdr-core/<session>.sock`
 * when `/run/user/<uid>` exists, else the session's state directory,
 * `${XDG_STATE_HOME:-~/.local/state}/herdr-core/<session>/<session>.sock`, with the session from
 * `HC_SESSION` or `default`. macOS has neither `XDG_RUNTIME_DIR` nor `/run`, so its core sits in the
 * state directory. A `socket` setting in the core's config file is not followed: a bridge that
 * cannot find the socket here says where it looked, and `COLLIE_MUX_ENDPOINT_HERDR_CORE` names any
 * other path.
 */
export function defaultHcSocket(
  env: Readonly<Record<string, string | undefined>>,
  uid: number,
  dirExists: (path: string) => boolean = existsSync,
  home: string = homedir(),
): string {
  const named = (env.HC_SOCKET ?? "").trim();
  if (named.length > 0) return named;
  const session = (env.HC_SESSION ?? "").trim() || "default";
  const runtime = (env.XDG_RUNTIME_DIR ?? "").trim();
  if (runtime.length > 0) return `${runtime}/herdr-core/${session}.sock`;
  const userRun = `/run/user/${String(uid)}`;
  if (dirExists(userRun)) return `${userRun}/herdr-core/${session}.sock`;
  const stateHome = (env.XDG_STATE_HOME ?? "").trim() || `${home}/.local/state`;
  return `${stateHome}/herdr-core/${session}/${session}.sock`;
}

// ── Field readers, the parse. Every `typeof` in this file sits in one of these. ──

function asObject(value: JsonValue | undefined): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function asArray(value: JsonValue | undefined): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

function str(record: JsonObject, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

function num(record: JsonObject, key: string): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** A terminal's labels: every string value of the record, anything else dropped. */
export type HcLabels = Record<string, string>;

function labelsOf(value: JsonValue | undefined) {
  const labels: HcLabels = {};
  for (const [key, raw] of Object.entries(asObject(value))) {
    if (typeof raw === "string") labels[key] = raw;
  }
  return labels;
}

function parseStatus(value: JsonValue | undefined): WireStatus | null {
  if (value === null || value === undefined) return null;
  const record = asObject(value);
  const state = str(record, "state");
  return state === "" ? null : { state, app: str(record, "app"), kind: str(record, "kind") };
}

function parseForeground(value: JsonValue | undefined): WireForeground | null {
  if (value === null || value === undefined) return null;
  const record = asObject(value);
  const pid = record.pid;
  const argv = record.argv;
  const goodPid = typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? { pid } : {};
  const goodArgv =
    Array.isArray(argv) && argv.every((word): word is string => typeof word === "string") ? { argv } : {};
  return { name: str(record, "name"), cwd: str(record, "cwd"), ...goodPid, ...goodArgv };
}

/** One terminal record. Exported for the fake core, which builds its answers from the same shape. */
export function parseTerminal(value: JsonValue | undefined): WireTerminal {
  const record = asObject(value);
  return {
    address: str(record, "address"),
    name: str(record, "name"),
    labels: labelsOf(record.labels),
    state: str(record, "state"),
    cwd: str(record, "cwd"),
    cols: num(record, "cols"),
    rows: num(record, "rows"),
    title: str(record, "title"),
    status: parseStatus(record.status),
    turn: num(record, "turn"),
    statusMs: typeof record.status_ms === "number" && Number.isFinite(record.status_ms) ? record.status_ms : null,
    pid: typeof record.pid === "number" && Number.isSafeInteger(record.pid) && record.pid > 0 ? record.pid : null,
    foreground: parseForeground(record.foreground),
    parent: str(record, "parent"),
  };
}

/** One JSON-RPC answer, decoded: its `result`, or an {@link HcError} for its `error`. */
function decodeAnswer(message: JsonObject, method: string): JsonValue {
  if (message.error !== undefined) {
    const error = asObject(message.error);
    const kind = str(asObject(error.data), "kind") || "unknown";
    throw new HcError(kind, `herdr-core ${method}: ${kind}: ${str(error, "message")}`);
  }
  if (message.result === undefined) throw new Error(`herdr-core ${method}: the answer carried no result`);
  return message.result;
}

function parseLine(line: string): JsonObject | null {
  try {
    return asObject(JSON.parse(line));
  } catch {
    return null;
  }
}

/** One frame: `[channel u32 LE][kind u8][len u32 LE][payload]`. */
function frame(channel: number, kind: number, payload: Uint8Array): Buffer {
  const header = Buffer.alloc(9);
  header.writeUInt32LE(channel, 0);
  header.writeUInt8(kind, 4);
  header.writeUInt32LE(payload.length, 5);
  return Buffer.concat([header, payload]);
}

/** One frame off the wire. */
interface Frame {
  readonly channel: number;
  readonly kind: number;
  readonly payload: Buffer;
}

/** The whole frames at the front of a buffer, and the bytes after them. */
interface FrameTake {
  readonly frames: Frame[];
  readonly rest: Buffer;
}

/** Whole frames off the front of `buf`, and what is left over. */
function takeFrames(buf: Buffer): FrameTake {
  const frames: Frame[] = [];
  let offset = 0;
  while (buf.length - offset >= 9) {
    const length = buf.readUInt32LE(offset + 5);
    if (buf.length - offset < 9 + length) break;
    frames.push({
      channel: buf.readUInt32LE(offset),
      kind: buf.readUInt8(offset + 4),
      payload: buf.subarray(offset + 9, offset + 9 + length),
    });
    offset += 9 + length;
  }
  return { frames, rest: buf.subarray(offset) };
}

let idCounter = 0;

function nextId(): number {
  idCounter += 1;
  return idCounter;
}

export class HcClient {
  // herdr: plain fields instead of parameter properties (Node's type stripping runs this file).
  private readonly socketPath: string;
  private readonly timeoutMs: number;
  constructor(socketPath: string, timeoutMs = DEFAULT_HC_TIMEOUT_MS) {
    this.socketPath = socketPath;
    this.timeoutMs = timeoutMs;
  }

  /** One plain-mode call on its own connection. Rejects on an error answer, a timeout or a close. */
  private call(method: string, params: JsonObject = {}, timeoutMs = this.timeoutMs): Promise<JsonValue> {
    const id = nextId();
    return new Promise<JsonValue>((resolve, reject) => {
      let buf = "";
      let settled = false;
      const socket: Socket = createConnection(this.socketPath);
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        fn();
      };
      const timer = setTimeout(() => finish(() => reject(new HcTimeout(method, timeoutMs))), timeoutMs);
      socket.setEncoding("utf8");
      socket.on("connect", () => {
        socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
      socket.on("data", (chunk: string) => {
        buf += chunk;
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const message = parseLine(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
          if (message === null) {
            finish(() => reject(new Error(`herdr-core ${method}: the answer was not JSON`)));
            return;
          }
          if (message.id === id) {
            finish(() => {
              try {
                resolve(decodeAnswer(message, method));
              } catch (err) {
                reject(err);
              }
            });
            return;
          }
          nl = buf.indexOf("\n");
        }
      });
      socket.on("error", (err) => finish(() => reject(err)));
      socket.on("close", () =>
        finish(() => reject(new Error(`herdr-core ${method}: connection closed before the answer`))),
      );
    });
  }

  /** Every LIVE terminal: this machine's, then each added machine's (`machine/t7`). */
  async listTerminals(): Promise<WireTerminal[]> {
    const result = asObject(await this.call("terminal.list", {}));
    return asArray(result.terminals).map(parseTerminal);
  }

  /** One terminal, live or finished. An unknown address rejects with `not_found`. */
  async getTerminal(address: string): Promise<WireTerminal> {
    return parseTerminal(await this.call("terminal.get", { terminal: address }));
  }

  /** herdr: set labels on a terminal (`terminal.label`), as `hc label` does. */
  async labelTerminal(address: string, labels: Readonly<Record<string, string>>): Promise<void> {
    await this.call("terminal.label", { terminal: address, labels: { ...labels } });
  }

  /** End the program: hangup, then terminate, then kill. */
  async killTerminal(address: string): Promise<void> {
    await this.call("terminal.kill", { terminal: address });
  }

  /**
   * A new terminal running this machine's shell. `no_parent` and `no_notify`, so a bridge that
   * itself runs inside an hc terminal never gets notes typed into that terminal.
   */
  async runShell(request: RunShellRequest): Promise<WireTerminal> {
    const params: JsonObject = { labels: { ...request.labels }, no_parent: true, no_notify: true };
    if (request.cwd !== undefined) params.cwd = request.cwd;
    if (request.argv !== undefined) params.argv = [...request.argv];
    if (request.name !== undefined) params.name = request.name;
    return parseTerminal(await this.call("terminal.run", params));
  }

  /**
   * herdr: a long-lived framed `terminal.attach`: the terminal's paint (raw VT bytes) arrives as DATA
   * on the attach channel, input bytes go back the same way. The attach names the terminal's OWN
   * size, so merely attaching resizes nothing; `resize` is what makes this viewer's size count.
   */
  attach(address: string, opts: AttachOptions): TerminalStream {
    const socket: Socket = createConnection(this.socketPath);
    let framed = false;
    let lineBuf = "";
    let frameBuf: Buffer = Buffer.alloc(0);
    let channel = -1;
    let closed = false;
    const getId = nextId();
    const attachId = nextId();
    // Input and resizes made before the channel opens wait for it.
    const queued: { kind: number; payload: Buffer }[] = [];
    const send = (kind: number, payload: Buffer) => {
      if (closed) return;
      if (channel < 0) queued.push({ kind, payload });
      else socket.write(frame(channel, kind, payload));
    };
    const finish = (reason: string, ended = false) => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      socket.destroy();
      opts.onClose(reason, ended);
    };
    const timer = setTimeout(() => finish("no answer to terminal.attach"), this.timeoutMs);
    const sendRpc = (id: number, method: string, params: JsonObject) => {
      socket.write(frame(0, FRAME_DATA, Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }))));
    };
    const onRpc = (message: JsonObject) => {
      try {
        if (message.id === getId) {
          const terminal = parseTerminal(decodeAnswer(message, "terminal.get"));
          sendRpc(attachId, "terminal.attach", { terminal: address, cols: terminal.cols, rows: terminal.rows });
        } else if (message.id === attachId) {
          channel = num(asObject(decodeAnswer(message, "terminal.attach")), "channel");
          clearTimeout(timer);
          for (const item of queued.splice(0)) send(item.kind, item.payload);
        }
      } catch (err) {
        finish(err instanceof Error ? err.message : String(err));
      }
    };
    const onFrames = (chunk: Buffer) => {
      frameBuf = Buffer.concat([frameBuf, chunk]);
      const taken = takeFrames(frameBuf);
      frameBuf = taken.rest;
      for (const { channel: on, kind, payload } of taken.frames) {
        if (on === 0 && kind === FRAME_DATA) {
          const message = parseLine(payload.toString("utf8"));
          if (message !== null) onRpc(message);
        } else if (on === channel && kind === FRAME_DATA) {
          opts.onData(payload);
        } else if (on === channel && kind === FRAME_CLOSE) {
          finish("the terminal closed the stream", true);
        }
        if (closed) return;
      }
    };
    socket.on("connect", () => {
      socket.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: nextId(), method: "hello", params: { generation: HC_GENERATION, framed: true } })}\n`,
      );
    });
    socket.on("data", (chunk: Buffer) => {
      if (framed) {
        onFrames(chunk);
        return;
      }
      lineBuf += chunk.toString("latin1");
      const nl = lineBuf.indexOf("\n");
      if (nl < 0) return;
      const hello = parseLine(Buffer.from(lineBuf.slice(0, nl), "latin1").toString("utf8"));
      const rest = Buffer.from(lineBuf.slice(nl + 1), "latin1");
      try {
        decodeAnswer(hello ?? {}, "hello");
      } catch (err) {
        finish(err instanceof Error ? err.message : String(err));
        return;
      }
      framed = true;
      sendRpc(getId, "terminal.get", { terminal: address });
      if (rest.length > 0) onFrames(rest);
    });
    socket.on("error", (err) => finish(err.message || "socket error"));
    socket.on("close", () => finish("connection closed"));
    return {
      write(bytes) {
        for (let offset = 0; offset < bytes.length; offset += MAX_FRAME_PAYLOAD) {
          send(FRAME_DATA, Buffer.from(bytes.subarray(offset, offset + MAX_FRAME_PAYLOAD)));
        }
      },
      resize(cols, rows) {
        const payload = Buffer.alloc(4);
        payload.writeUInt16LE(cols, 0);
        payload.writeUInt16LE(rows, 2);
        send(FRAME_RESIZE, payload);
      },
      close() {
        if (closed) return;
        send(FRAME_CLOSE, Buffer.alloc(0));
        finish("closed");
      },
    };
  }
}
