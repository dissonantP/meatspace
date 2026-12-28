import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { WebSocket } from "ws";
import { endProcess } from "../holder-update";
import { SECRET, SOCKET } from "./places";
import type { Attached, Attachment, HolderInterface, HolderMessage, ToHolder } from "./protocol";
import { speaks } from "./versions";

/** How long to try again while the holder starts, or hasn't seen yet that the server before this one ended. */
const TRY_FOR_MS = 15_000;
const AGAIN_MS = 50;
/** How long one that takes the connection may take to say what's there. */
const SAYS_MS = 10_000;
/** What's read no further while the listener has this much still; beyond it, it waits in the holder. */
const MOST_WAITING = 1024 * 1024;
const ROOM_MS = 50;

/** A holder that's a process of its own (./serve.ts), reached through the folder it was started with. */
export class RemoteHolder implements HolderInterface {
  constructor(
    private readonly folder: string,
    private readonly tryForMs = TRY_FOR_MS,
    /** Starts it, where nothing else does: called whenever it doesn't answer. */
    private readonly start?: () => void,
  ) {}

  async attach(
    listener: (message: HolderMessage) => void,
    lost: () => void,
    backlog: () => number = () => 0,
  ): Promise<Attachment> {
    let detached = false;
    let connection: WebSocket | undefined;
    const makeRoom = () => {
      if (!connection || connection.isPaused || detached || backlog() < MOST_WAITING) return;
      const ws = connection;
      ws.pause();
      const look = setInterval(() => {
        // One that's paused wouldn't see the other side's end of it.
        if (!detached && backlog() >= MOST_WAITING) return;
        clearInterval(look);
        ws.resume();
      }, ROOM_MS);
    };
    const { ws, head } = await dialHolder(
      this.folder,
      (data) => {
        if (detached) return;
        const message = JSON.parse(data) as HolderMessage;
        // As in the holder itself: one that can't be handled mustn't end the server.
        try {
          listener(message);
        } catch (e) {
          console.error(`agents: handling ${message.type} failed:`, e);
        }
        makeRoom();
      },
      () => detached || lost(),
      this.tryForMs,
      this.start,
    );
    connection = ws;
    const send = (message: ToHolder) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    };
    return {
      ...head,
      send: (command) => send({ command }),
      confirm: (session, n) => send({ confirm: { session, n } }),
      detach: () => {
        detached = true;
        ws.resume();
        ws.close();
      },
    };
  }
}

/**
 * Attaches to the holder in `folder`, and tries again for a while if it doesn't answer. Gives what it said first; each
 * message after that goes to `onMessage` as it came, and `onClose` is called once the connection has ended.
 */
async function dialHolder(
  folder: string,
  onMessage: (data: string) => void,
  onClose: () => void,
  tryForMs = TRY_FOR_MS,
  start?: () => void,
): Promise<{ ws: WebSocket; head: Attached }> {
  const until = Date.now() + tryForMs;
  let ended: number | undefined;
  for (;;) {
    try {
      return await dialOnce(folder, onMessage, onClose);
    } catch (e) {
      // It runs from a version this can't talk to any more; nothing else would ever end it. What starts it starts another.
      if (e instanceof OtherProtocolError && ended !== e.head.pid) {
        ended = e.head.pid;
        console.error(`agents: ${e.message}, so it's ended`);
        await endProcess(ended);
      }
      start?.();
      if (Date.now() >= until) throw new Error(`what runs the agents doesn't answer: ${(e as Error).message}`);
      await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
    }
  }
}

async function dialOnce(folder: string, onMessage: (data: string) => void, onClose: () => void) {
  // New each time the holder starts.
  const secret = readFileSync(join(folder, SECRET), "utf8");
  const ws = new WebSocket("ws://holder/", {
    createConnection: () => connect({ path: join(folder, SOCKET) }),
    headers: { authorization: `Bearer ${secret}` },
    perMessageDeflate: false,
    maxPayload: 0,
  });
  return new Promise<{ ws: WebSocket; head: Attached }>((resolve, reject) => {
    let attached = false;
    const tooLong = setTimeout(() => {
      reject(new Error("it says nothing"));
      ws.terminate();
    }, SAYS_MS);
    ws.on("error", (e) => {
      if (attached) console.error("agents: the connection to what runs them:", e);
      else reject(e);
    });
    ws.on("close", () => {
      clearTimeout(tooLong);
      if (attached) onClose();
      else reject(new Error("it closed the connection"));
    });
    ws.on("message", (data) => {
      if (attached) return onMessage(String(data));
      clearTimeout(tooLong);
      const head = JSON.parse(String(data)) as Attached;
      if (!speaks(head.protocol)) {
        reject(new OtherProtocolError(head));
        return ws.close();
      }
      attached = true;
      resolve({ ws, head });
    });
  });
}

/** The holder that runs is from a version this one can't talk to. */
class OtherProtocolError extends Error {
  constructor(readonly head: Pick<Attached, "protocol" | "pid">) {
    super(`what runs the agents speaks version ${head.protocol}, which this one doesn't`);
  }
}
