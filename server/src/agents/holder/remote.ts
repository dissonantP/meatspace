import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { WebSocket } from "ws";
import { SECRET, SOCKET } from "./places";
import type { Attached, Attachment, HolderInterface, HolderMessage, ToHolder } from "./protocol";
import { speaks } from "./versions";

/** How long to try again while the holder starts, or hasn't seen yet that the server before this one ended. */
const TRY_FOR_MS = 15_000;
const AGAIN_MS = 200;

/** A holder that's a process of its own (./serve.ts), reached through the folder it was started with. */
export class RemoteHolder implements HolderInterface {
  constructor(
    private readonly folder: string,
    private readonly tryForMs = TRY_FOR_MS,
  ) {}

  async attach(listener: (message: HolderMessage) => void, lost: () => void): Promise<Attachment> {
    const until = Date.now() + this.tryForMs;
    for (;;) {
      try {
        return await this.connect(listener, lost);
      } catch (e) {
        if (e instanceof OtherProtocolError) throw e;
        if (Date.now() >= until) throw new Error(`what runs the agents doesn't answer: ${(e as Error).message}`);
        await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
      }
    }
  }

  private connect(listener: (message: HolderMessage) => void, lost: () => void): Promise<Attachment> {
    // New each time the holder starts.
    const secret = readFileSync(join(this.folder, SECRET), "utf8");
    const ws = new WebSocket("ws://holder/", {
      createConnection: () => connect({ path: join(this.folder, SOCKET) }),
      headers: { authorization: `Bearer ${secret}` },
      perMessageDeflate: false,
      maxPayload: 0,
    });
    const send = (message: ToHolder) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    };
    return new Promise((resolve, reject) => {
      let attached = false;
      let detached = false;
      ws.on("error", (e) => {
        if (attached) console.error("agents: the connection to what runs them:", e);
        else reject(e);
      });
      ws.on("close", () => {
        if (!attached) reject(new Error("it closed the connection"));
        else if (!detached) lost();
      });
      ws.on("message", (data) => {
        const message: unknown = JSON.parse(String(data));
        if (attached) {
          if (detached) return;
          // As in the holder itself: one that can't be handled mustn't end the server.
          try {
            listener(message as HolderMessage);
          } catch (e) {
            console.error(`agents: handling ${(message as HolderMessage).type} failed:`, e);
          }
          return;
        }
        const head = message as Attached;
        if (!speaks(head.protocol)) {
          reject(
            new OtherProtocolError(`what runs the agents speaks version ${head.protocol}, which this server doesn't`),
          );
          return ws.close();
        }
        attached = true;
        resolve({
          ...head,
          send: (command) => send({ command }),
          confirm: (session, n) => send({ confirm: { session, n } }),
          detach: () => {
            detached = true;
            ws.close();
          },
        });
      });
    });
  }
}

/** The holder that runs is from a version this one can't talk to. */
export class OtherProtocolError extends Error {}
