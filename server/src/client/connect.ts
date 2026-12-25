import { WebSocket } from "ws";
import { greetServer, type KnownServer } from "../machines/handshake";
import { type Identity, identityOf, newKey } from "../machines/keys";
import { answer } from "../machines/link";
import { MACHINES_PATH, MAX_MESSAGE_BYTES } from "../machines/path";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The address clients connect to on `server`. Only https, but for a server on this same machine: what goes over it is private. */
export function connectUrl(server: string): string {
  const url = new URL(server);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname)))
    throw new Error(`${server} isn't an https address: the connection would be readable on the way`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = MACHINES_PATH;
  url.search = "";
  url.hash = "";
  return url.href;
}

const open = (server: string, signal?: AbortSignal) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(connectUrl(server), {
      maxPayload: MAX_MESSAGE_BYTES,
      perMessageDeflate: false,
      allowSynchronousEvents: false,
      handshakeTimeout: 15_000,
    });
    ws.once("open", () => resolve(ws));
    ws.once("error", (e) => reject(new Error(`can't reach ${server}: ${e.message || (e as { code?: string }).code}`)));
    const stop = () => ws.terminate();
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop);
    ws.once("close", () => signal?.removeEventListener("abort", stop));
    // Later ones are followed by its close.
    ws.on("error", () => undefined);
  });

/** Connects once, until `signal` aborts, and shows each side who the other is; the open connection, this machine's name and the server's key. */
export async function connect(
  server: string,
  identity: Identity,
  known: KnownServer,
  { code, signal }: { code?: string; signal?: AbortSignal | undefined } = {},
) {
  const ws = await open(server, signal);
  try {
    return { ws, ...(await greetServer(ws, identity, known, code)) };
  } catch (e) {
    ws.terminate();
    throw e;
  }
}

/**
 * Pairs this machine with the server the user's `code` came from; its name there, the server's key and its own new key.
 * Each pairing has its own, so no two servers know the machine by the same one.
 */
export async function pair(server: string, code: string, key = newKey()) {
  const [secret, print, ...rest] = code.trim().split(".");
  if (!secret || !print || rest.length) throw new Error("that isn't a whole pairing code");
  const { ws, name, serverKey } = await connect(server, identityOf(key), { fingerprint: print }, { code: secret });
  ws.close();
  return { name, serverKey, key };
}

/** Connects and answers the server's requests with `fetch` until the connection ends. */
export async function serveOnce(
  server: string,
  identity: Identity,
  serverKey: string,
  fetch: (req: Request) => Response | Promise<Response>,
  /** `mustUpdate`: the server only asks how this machine is, as its client is too old. */
  onConnected: (mustUpdate: boolean) => void,
  signal?: AbortSignal,
): Promise<void> {
  const { ws, mustUpdate } = await connect(server, identity, { key: serverKey }, { signal });
  await answer(ws, fetch, () => onConnected(mustUpdate));
}
