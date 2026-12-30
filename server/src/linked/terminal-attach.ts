import { type LinkApiCall, TERMINAL_PIECE, TerminalOutput, type TerminalSize } from "@meatspace/shared";
import type { TerminalBackend, TerminalStream } from "../terminals/backend";
import type { Links } from "./links";
import type { Others } from "./others";
import { eventData } from "./sse";

/** What the live stream of a browser needs of a terminal (terminals/socket.ts). */
export type TerminalViews = Pick<TerminalBackend, "attach"> & { get: (id: string) => Promise<unknown> };

/**
 * The terminals of a linked Meatspace, attached from here: its output comes as a stream, and what's typed and the size go
 * as calls, one at a time, so they arrive in order. What the other side sends is only ever bytes for the screen.
 */
export function linkedTerminals(others: Pick<Others, "call">, links: Links): (link: string) => TerminalViews {
  /** Ends a view whose link has gone off here: a stream over a machine's client goes on by itself. */
  const watching = new Set<() => void>();
  const look = () => {
    for (const check of watching) check();
  };
  links.on("change", look);
  links.on("removed", look);
  const live = (id: string) => {
    const link = links.get(id);
    return !!link && links.live(link);
  };
  return (link) => ({
    get: async () => (live(link) ? true : null),
    attach(id, { onData, onClose }): TerminalStream {
      const gone = new AbortController();
      const typed: Uint8Array[] = [];
      let size: TerminalSize | undefined;
      /** The stream is open there, so there's something to type into. */
      let ready = false;
      let sending = false;
      let closed = false;
      const close = () => {
        closed = true;
        watching.delete(check);
        gone.abort();
      };
      const end = (reason: string, ended: boolean) => {
        if (closed) return;
        close();
        onClose(reason, ended);
      };
      const check = () => {
        if (!live(link)) end("the link is off", true);
      };
      watching.add(check);
      const call = (method: LinkApiCall["method"], what: string, body?: unknown) => {
        const path = `terminals/${encodeURIComponent(id)}/${what}`;
        return others.call(
          link,
          { method, path, ...(body !== undefined && { body: JSON.stringify(body) }) },
          gone.signal,
        );
      };
      /** The next call that's due: the size, else what's typed. */
      const next = () => {
        if (size) {
          const body = size;
          size = undefined;
          return call("POST", "size", body);
        }
        if (!typed.length) return undefined;
        const all = Buffer.concat(typed.splice(0));
        if (all.length > TERMINAL_PIECE) typed.push(all.subarray(TERMINAL_PIECE));
        return call("POST", "input", { data: all.subarray(0, TERMINAL_PIECE).toString("base64") });
      };
      const send = async () => {
        if (!ready || sending || closed) return;
        sending = true;
        for (let due = next(); due && !closed; due = next()) {
          const { answer } = await due;
          await answer.body?.cancel();
          if (!answer.ok) return end("what was typed didn't get there", false);
        }
        sending = false;
      };
      const flush = () => void send().catch(() => end("what was typed didn't get there", false));
      const read = async () => {
        const { answer } = await call("GET", "output");
        // Gone there, or no longer the link's to have.
        if (!answer.ok || !answer.body) {
          await answer.body?.cancel();
          return end("it can't be opened", answer.status === 403 || answer.status === 404);
        }
        ready = true;
        flush();
        for await (const data of eventData(answer.body)) {
          if (closed) return;
          const event = TerminalOutput.parse(JSON.parse(data));
          if ("ended" in event) return end("the terminal ended", true);
          onData(Buffer.from(event.data, "base64"));
        }
        end("the stream ended", false);
      };
      read().catch((e) => end(e instanceof Error ? e.message : String(e), false));
      return {
        write: (bytes) => {
          if (closed) return;
          typed.push(new Uint8Array(bytes));
          flush();
        },
        resize: (cols, rows) => {
          size = { cols, rows };
          flush();
        },
        close,
      };
    },
  });
}
