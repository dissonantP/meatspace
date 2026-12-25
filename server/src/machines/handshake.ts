import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
import { z } from "zod";
import { fingerprint, type Identity, signText, verifyText } from "./keys";

// How a client and the server show each other who they are, over a WebSocket just opened by the client. Each signs
// both sides' random numbers with its own key, so nothing seen on the way can be used again, and neither key leaves
// its machine. The server goes first: a client sends its pairing code only to the server the code names.
//
//   client -> server   { nonce }
//   server -> client   { nonce, key, signature }
//   client -> server   { key, signature, protocol, code? }     a code: pair me
//   server -> client   { name, update? } or { refused }     update: only GET /status is asked of you until you're updated
//
// Some things never change, so that any client that was ever paired can connect, say how it is, and be updated
// (frozen.test.ts is such a client):
//
// - MACHINES_PATH, and HTTP/2 over the WebSocket there, on which the server asks.
// - This handshake, with the texts that are signed, and pairing codes: `<secret>.<fingerprint>`. A refusal may be a new one.
// - GET /status: what's in ClientStatus, any of which may be missing.
// - GET /machines/release: { release }, a whole number.
// - GET /machines/install.sh: a script for sh starting with #!/bin/sh, run with `<server> --update` or, to only fetch it,
//   `<server> --update --get-only`.
//
// All the rest is versioned by PROTOCOL.

/**
 * The version of what's asked over the connection. It goes up only when a client that wasn't updated couldn't do its
 * work any more, or not as safely: a session parameter that restricts an agent is one, as an older client drops what it
 * doesn't know (client/agent-rules.ts).
 */
export const PROTOCOL = 1;

/** How long each side gives the whole handshake. */
const HANDSHAKE_MS = 10_000;

const Nonce = z.string().min(22).max(100);
const Text = z.string().min(1).max(500);
const Hello = z.object({ nonce: Nonce });
const Server = z.object({ nonce: Nonce, key: Text, signature: Text });
const Client = z.object({ key: Text, signature: Text, protocol: z.number().int(), code: Text.optional() });
const Refusal = z.enum(["unknown", "code", "protocol", "signature"]);
const Verdict = z.union([z.object({ name: Text, update: z.boolean().optional() }), z.object({ refused: Text })]);

/** Why a server refuses a client: it isn't a paired one, its code is wrong or used, or one of the two is too old. */
export type Refusal = z.infer<typeof Refusal>;
export class RefusedError extends Error {
  constructor(readonly reason: string) {
    const known: Record<Refusal, string> = {
      unknown: "the server doesn't know this machine: it was removed there, or never paired",
      code: "the pairing code is wrong, used or expired",
      protocol: "this client and the server are too far apart in version: update the client",
      signature: "the server refused this machine's signature",
    };
    super(
      Refusal.safeParse(reason).success
        ? known[reason as Refusal]
        : `the server refused this machine: ${JSON.stringify(reason)}`,
    );
  }
}
/** The server isn't the one this client was paired with. */
export class WrongServerError extends Error {}

const serverText = (client: string, server: string) => `meatspace server\n${client}\n${server}`;
/** Names the server it's for, so a server can't pass a client's proof on to another server that knows the client. */
export const clientText = (serverKey: string, client: string, server: string, code = "") =>
  `meatspace client\n${serverKey}\n${client}\n${server}\n${code}`;

/** The next message as `schema` has it; fails if it's anything else or the socket closes. */
function next<T>(ws: WebSocket, schema: z.ZodType<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const done = (settle: () => void) => {
      ws.off("message", onMessage).off("close", onClose).off("error", onError);
      settle();
    };
    const onMessage = (data: Buffer) =>
      done(() => {
        try {
          resolve(schema.parse(JSON.parse(data.toString())));
        } catch {
          reject(new Error("the other side doesn't speak Meatspace's connection"));
        }
      });
    const onClose = () => done(() => reject(new Error("the connection closed")));
    const onError = (e: Error) => done(() => reject(e));
    ws.on("message", onMessage).on("close", onClose).on("error", onError);
  });
}

/** `handshake`'s outcome, or its failure when it takes too long, which also ends the connection. */
async function inTime<T>(ws: WebSocket, handshake: Promise<T>): Promise<T> {
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    ws.terminate();
  }, HANDSHAKE_MS);
  try {
    return await handshake;
  } catch (e) {
    throw late ? new Error("the other side didn't answer") : e;
  } finally {
    clearTimeout(timer);
  }
}

const send = (ws: WebSocket, message: unknown) => ws.send(JSON.stringify(message));
const newNonce = () => randomBytes(24).toString("base64url");

export type Admitted = { name: string; update?: boolean };

/** What the server decides about a client that has proved it holds `key`: the machine's name, or why not. */
export type Admit = (client: { key: string; protocol: number; code?: string | undefined }) => Admitted | Refusal;

/** The server's side; what `admit` said of the client, or undefined if it was refused (and told so). */
export const acceptClient = (ws: WebSocket, identity: Identity, admit: Admit) =>
  inTime(ws, accept(ws, identity, admit));

async function accept(ws: WebSocket, identity: Identity, admit: Admit): Promise<Admitted | undefined> {
  const theirs = (await next(ws, Hello)).nonce;
  const ours = newNonce();
  const answer = next(ws, Client);
  send(ws, { nonce: ours, key: identity.publicKey, signature: signText(identity, serverText(theirs, ours)) });
  const { key, signature, protocol, code } = await answer;
  const verdict = verifyText(key, clientText(identity.publicKey, theirs, ours, code), signature)
    ? admit({ key, protocol, code })
    : "signature";
  if (typeof verdict === "string") {
    send(ws, { refused: verdict });
    return undefined;
  }
  send(ws, verdict);
  return verdict;
}

/** How a client knows the server: by its key, or by the fingerprint a pairing code carries. */
export type KnownServer = { key: string } | { fingerprint: string };

/**
 * The client's side: resolves with its name on the server and the server's key. Fails with WrongServerError before
 * anything of the client's is sent, and with RefusedError if the server won't have it.
 */
export const greetServer = (ws: WebSocket, identity: Identity, server: KnownServer, code?: string) =>
  inTime(ws, greet(ws, identity, server, code));

async function greet(ws: WebSocket, identity: Identity, server: KnownServer, code?: string) {
  const ours = newNonce();
  const hello = next(ws, Server);
  send(ws, { nonce: ours });
  const { nonce: theirs, key, signature } = await hello;
  const known = "key" in server ? key === server.key : fingerprint(key) === server.fingerprint;
  if (!known || !verifyText(key, serverText(ours, theirs), signature))
    throw new WrongServerError("this isn't the Meatspace server this machine was paired with");
  const verdict = next(ws, Verdict);
  send(ws, {
    key: identity.publicKey,
    signature: signText(identity, clientText(key, ours, theirs, code)),
    protocol: PROTOCOL,
    ...(code !== undefined && { code }),
  });
  const answer = await verdict;
  if ("refused" in answer) throw new RefusedError(answer.refused);
  return { name: answer.name, serverKey: key, mustUpdate: answer.update ?? false };
}
