import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import {
  ClientStatus,
  CodexInfo,
  HostId,
  LOCAL_HOST,
  type LoosestMode,
  type MachineInfo,
  type PairingCode,
} from "@meatspace/shared";
import { type WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { RELEASE } from "../client/release";
import { writeJsonFile } from "../json-file";
import { closeNow, upgradePath } from "../net/web-sockets";
import { PairingCodes } from "./codes";
import { type Admit, acceptClient, PROTOCOL } from "./handshake";
import { fingerprint, type Identity, loadIdentity } from "./keys";
import { AnswerError, type AnswerLimits, DisconnectedError, Link, type LinkRequest } from "./link";
import { MACHINES_PATH, MAX_MESSAGE_BYTES } from "./path";

/**
 * Connections that haven't shown who they are yet, at most: anyone who reaches the server can open one. The oldest makes
 * room for the next, so idle ones can't keep the machines out: a real client is through in a moment.
 */
const MAX_UNKNOWN = 100;

/** What a client says, read a field at a time: one it says in another way, being older or newer, is only not known. */
const claim = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);
const said = ClientStatus.shape;
const Claims = z.object({
  platform: claim(said.platform),
  release: claim(said.release),
  folders: claim(said.folders),
  terminals: claim(said.terminals),
  loosestMode: claim(said.loosestMode),
  autoUpdate: claim(said.autoUpdate),
});

/** What's kept of a machine: its client's public key while it's paired, and what the client last said. */
const Machine = z.object({
  key: z.string().optional(),
  pairedAt: z.string().optional(),
  lastSeen: z.string().optional(),
  ...Claims.shape,
  codex: claim(CodexInfo),
});
type Machine = z.infer<typeof Machine>;
const MachinesFile = z.record(HostId, Machine);

/** No machine of that name. */
export class NoMachineError extends Error {}
/** A name that can't be a machine's. */
export class MachineNameError extends Error {}

/**
 * The other machines that run the Meatspace client, by name, in `<config>/machines.json`. A machine is paired with a
 * one-time code, which the user makes for its name; after that its client is known by its key, and whatever it says
 * is only about the machine that key is for. Emits `change` with a machine's name when it connects, goes or is removed.
 */
export class Machines extends EventEmitter<{ change: [name: string] }> {
  private readonly file: string;
  private readonly identity: Identity;
  private known: Record<string, Machine>;
  private readonly links = new Map<string, Link>();
  /** Those whose client is too old to be used: they're only asked how they are. */
  private readonly outdated = new Map<string, Link | undefined>();
  /** This run of the server, for a client to tell its agents from those an earlier run left behind. */
  readonly run = randomUUID();
  private readonly codes: PairingCodes;

  constructor(
    configDir: string,
    /** Whether any space is on the machine, which keeps its name when its client is removed. */
    private readonly inUse: (name: string) => boolean = () => false,
    private readonly now: () => number = Date.now,
    /** The release of the client this server gives out. */
    private readonly release = RELEASE,
  ) {
    super();
    this.codes = new PairingCodes(now);
    this.file = join(configDir, "machines.json");
    this.identity = loadIdentity(join(configDir, "machines-key.pem"));
    this.known = existsSync(this.file) ? MachinesFile.parse(JSON.parse(readFileSync(this.file, "utf8"))) : {};
  }

  list(): MachineInfo[] {
    return Object.entries(this.known)
      .map(([name, { key, codex: _, release, ...machine }]) => ({
        name,
        paired: key !== undefined,
        connected: this.links.has(name),
        ...(this.outdated.has(name) && { needsUpdate: true }),
        ...(release !== undefined && release !== this.release && { updateAvailable: true }),
        ...machine,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The loosest permission mode the machine allows, as its client last said. */
  loosestMode(name: string): LoosestMode {
    return this.known[name]?.loosestMode ?? "bypassPermissions";
  }

  /** Codex on the machine, as its client last said. */
  codex(name: string): CodexInfo | undefined {
    return this.known[name]?.codex;
  }

  has(name: string): boolean {
    return Object.hasOwn(this.known, name);
  }

  /** A new code that pairs one client as `name`, replacing the machine's earlier code. A client it has now stays until the code is used. */
  newCode(name: string): PairingCode {
    if (name === LOCAL_HOST) throw new MachineNameError(`${LOCAL_HOST} is the machine running Meatspace`);
    const { secret, expires } = this.codes.add(name);
    // The server's fingerprint goes with it, so the client can tell it's talking to this server.
    return {
      code: `${secret}.${fingerprint(this.identity.publicKey)}`,
      expiresAt: new Date(expires).toISOString(),
    };
  }

  /** Cuts the machine off for good: its key and code stop working at once. Its name stays while spaces are on it. */
  remove(name: string) {
    if (!this.has(name)) throw new NoMachineError(`no machine ${name}`);
    if (!this.known[name]?.key && this.inUse(name)) throw new MachineNameError(`there are still spaces on ${name}`);
    // Its connection first: that ends even if the rest fails.
    this.codes.dropFor(name);
    this.cutOff(name);
    try {
      if (this.inUse(name)) this.update(name, { key: undefined, pairedAt: undefined });
      else {
        const { [name]: _, ...others } = this.known;
        this.save(others);
      }
    } finally {
      this.emit("change", name);
    }
  }

  /** Ends the machine's connection, if there is one; a client that's still paired connects again by itself. */
  disconnect(name: string) {
    if (this.cutOff(name)) this.emit("change", name);
  }

  private cutOff(name: string): boolean {
    const link = this.links.get(name);
    this.links.delete(name);
    link?.close();
    this.outdated.get(name)?.close();
    return this.outdated.delete(name) || link !== undefined;
  }

  /** Ends every connection, once what was asked on it is sent. */
  async close() {
    await Promise.all([...this.links.values()].map((link) => link.finish()));
  }

  /** Asks the machine's client (see Link.fetch); DisconnectedError while it isn't connected. */
  fetch(name: string, path: string, init?: LinkRequest): Promise<Response> {
    const link = this.links.get(name);
    if (!link) return Promise.reject(new DisconnectedError(`${name}'s client isn't connected`));
    return link.fetch(path, init);
  }

  /** Asks the machine's client for a JSON answer (see Link.ask). */
  ask<T>(name: string, path: string, schema: z.ZodType<T>, init?: LinkRequest, limits?: AnswerLimits): Promise<T> {
    const link = this.links.get(name);
    if (!link) return Promise.reject(new DisconnectedError(`${name}'s client isn't connected`));
    return link.ask(path, schema, init, limits);
  }

  connected(name: string): boolean {
    return this.links.has(name);
  }

  /** Resolves once the machine is connected; fails if `signal` aborts first. */
  async whenConnected(name: string, signal: AbortSignal): Promise<void> {
    while (!this.connected(name)) {
      signal.throwIfAborted();
      await once(this, "change", { signal });
    }
  }

  /** Takes clients' connections at MACHINES_PATH. */
  listen(server: EventEmitter) {
    const sockets = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_MESSAGE_BYTES,
      perMessageDeflate: false,
      // Or HTTP/2's first bytes could be read in the same tick as the last of the handshake, before anything takes them.
      allowSynchronousEvents: false,
    });
    const unknown = new Set<Duplex>();
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      if (upgradePath(req) !== MACHINES_PATH) return;
      socket.on("error", () => socket.destroy());
      // A client isn't a browser: a web page has no business here.
      if (req.headers.origin !== undefined) return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      const [oldest] = unknown;
      if (oldest && unknown.size >= MAX_UNKNOWN) {
        unknown.delete(oldest);
        oldest.destroy();
      }
      unknown.add(socket);
      const met = () => unknown.delete(socket);
      socket.once("close", met);
      sockets.handleUpgrade(req, socket, head, (ws) => {
        ws.on("error", () => ws.terminate());
        void this.accept(ws, met);
      });
    });
  }

  /** `met`: called once it's known who's there. */
  private async accept(ws: WebSocket, met: () => void) {
    // One that doesn't get through the handshake is nobody's: dropped, and not worth a word.
    const client = await acceptClient(ws, this.identity, (client) => {
      try {
        return this.admit(client);
      } catch (e) {
        console.error("a machine couldn't be let in:", e);
        throw e;
      }
    }).catch(() => undefined);
    if (!client) return closeNow(ws);
    const { name, update } = client;
    met();
    try {
      const { key } = this.known[name] ?? {};
      const link = await Link.over(ws);
      // Removed, or paired anew, meanwhile.
      if (ws.readyState !== ws.OPEN || !key || this.known[name]?.key !== key) return ws.terminate();
      await (update ? this.keep(name, link) : this.use(name, link));
    } catch (e) {
      // One that went away at once, as a client that only pairs does, is no trouble.
      if (!(e instanceof DisconnectedError)) console.error(`machine ${name}:`, e);
      ws.terminate();
    }
  }

  private readonly admit: Admit = ({ key, protocol, code }) => {
    const name = code === undefined ? this.nameOf(key) : this.codes.nameFor(code);
    if (name === undefined) return code === undefined ? "unknown" : "code";
    if (protocol !== PROTOCOL) {
      if (code !== undefined) return "protocol";
      this.disconnect(name);
      this.outdated.set(name, undefined);
      return { name, update: true };
    }
    if (code !== undefined) {
      // One key is one machine: a client paired again under another name leaves the old one.
      const before = this.nameOf(key);
      if (before !== undefined && before !== name) this.remove(before);
      this.update(name, { key, pairedAt: new Date(this.now()).toISOString() });
      this.codes.use(code);
      // The client that had the name is cut off now, not when the new one connects.
      this.disconnect(name);
    }
    this.outdated.get(name)?.close();
    this.outdated.delete(name);
    return { name };
  };

  private nameOf(key: string): string | undefined {
    return Object.keys(this.known).find((name) => this.known[name]?.key === key);
  }

  /** Uses the machine's new connection, until it ends. */
  private async use(name: string, link: Link) {
    // The machine connected again before this side saw the old connection go.
    this.links.get(name)?.close();
    this.links.set(name, link);
    try {
      const status = await link.ask("/status", Claims);
      if (this.links.get(name) === link) {
        this.update(name, { ...status, lastSeen: new Date(this.now()).toISOString() });
        this.emit("change", name);
        await this.askCodex(name, link);
        await link.closed;
      }
    } finally {
      link.close();
      if (this.links.get(name) === link) {
        this.links.delete(name);
        this.update(name, { lastSeen: new Date(this.now()).toISOString() });
        this.emit("change", name);
      }
    }
  }

  /** Asks for the machine's Codex. What's known of it stays if the connection goes first; a client that has none says so. */
  private async askCodex(name: string, link: Link) {
    let codex: CodexInfo | undefined;
    try {
      codex = await link.ask("/codex", CodexInfo);
    } catch (e) {
      if (!(e instanceof AnswerError)) return;
    }
    if (this.links.get(name) !== link || isDeepStrictEqual(codex, this.known[name]?.codex)) return;
    this.update(name, { codex });
    this.emit("change", name);
  }

  /** Keeps the connection of a machine whose client is too old for more than saying how it is. */
  private async keep(name: string, link: Link) {
    // An updated one came meanwhile.
    if (!this.outdated.has(name)) return link.close();
    this.outdated.get(name)?.close();
    this.outdated.set(name, link);
    try {
      const status = await link.ask("/status", Claims);
      if (this.outdated.get(name) === link) this.update(name, status);
      await link.closed;
    } finally {
      link.close();
      if (this.outdated.get(name) === link) {
        this.update(name, { lastSeen: new Date(this.now()).toISOString() });
        this.outdated.set(name, undefined);
      }
      this.emit("change", name);
    }
  }

  private update(name: string, change: { [K in keyof Machine]?: Machine[K] | undefined }) {
    this.save({ ...this.known, [name]: Machine.parse({ ...this.known[name], ...change }) });
  }

  /** Written first, so what's in use is never something that couldn't be kept. */
  private save(known: Record<string, Machine>) {
    writeJsonFile(this.file, known);
    this.known = known;
  }
}
