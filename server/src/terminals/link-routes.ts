import { TERMINAL_PIECE, TerminalInput, type TerminalOutput, TerminalSize } from "@meatspace/shared";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
import type { TerminalBackend, TerminalStream } from "./backend";

/** Only a link's user (see linked/operated.ts): for everyone else a terminal's stream is the WebSocket (socket.ts). */
const linkOnly = createMiddleware(async (c, next) => {
  if (c.get("linkUser") === undefined) return c.json({ error: "not found" }, 404);
  await next();
});

/** One terminal a link has open: the attach that shows it, which is also what's typed into. */
function output(backend: TerminalBackend, id: string, opened: Set<TerminalStream>, left: () => void) {
  const encoder = new TextEncoder();
  let stream: TerminalStream | undefined;
  let done = false;
  const gone = () => {
    done = true;
    if (stream) opened.delete(stream);
    left();
    stream?.close();
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: TerminalOutput) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      stream = backend.attach(id, {
        onData: (bytes) => {
          if (done) return;
          for (let at = 0; at < bytes.length; at += TERMINAL_PIECE)
            send({ data: Buffer.from(bytes.subarray(at, at + TERMINAL_PIECE)).toString("base64") });
        },
        onClose: (_, ended) => {
          if (done) return;
          if (ended) send({ ended: true });
          gone();
          controller.close();
        },
      });
      if (!done) opened.add(stream);
    },
    cancel: gone,
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

/**
 * Under /api/terminals: a terminal's output as a stream of events, and what's typed into it and the size it's to have as
 * calls, which go to the newest of the link's streams of it. Whether the link may is decided before (linked/operated.ts).
 */
export const linkTerminalRoutes = (backend: TerminalBackend) => {
  /** By link and terminal. */
  const open = new Map<string, Set<TerminalStream>>();
  const newest = (key: string) => [...(open.get(key) ?? [])].at(-1);
  const key = (link: string | undefined, id: string) => `${link} ${id}`;
  // usersOnly: agents are refused, and aren't told of these routes.
  return new Hono()
    .get("/:id/output", usersOnly, linkOnly, (c) => {
      const id = c.req.param("id");
      const of = key(c.get("linkUser"), id);
      const opened = open.get(of) ?? new Set();
      open.set(of, opened);
      return output(backend, id, opened, () => {
        if (!opened.size && open.get(of) === opened) open.delete(of);
      });
    })
    .post("/:id/input", usersOnly, linkOnly, withBody(TerminalInput), (c) => {
      const stream = newest(key(c.get("linkUser"), c.req.param("id")));
      if (!stream) return c.json({ error: "the terminal isn't open" }, 409);
      stream.write(Buffer.from(c.var.body.data, "base64"));
      return c.body(null, 204);
    })
    .post("/:id/size", usersOnly, linkOnly, withBody(TerminalSize), (c) => {
      const stream = newest(key(c.get("linkUser"), c.req.param("id")));
      if (!stream) return c.json({ error: "the terminal isn't open" }, 409);
      stream.resize(c.var.body.cols, c.var.body.rows);
      return c.body(null, 204);
    });
};
