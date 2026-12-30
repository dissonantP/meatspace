import type { Readable, Writable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";

// How Meatspace and a machine's client start talking, once Meatspace has run `meatspace-client attach` there and its
// stdin and stdout are the client's. The client speaks first, a line; Meatspace answers with one; then comes HTTP/2,
// on which Meatspace asks and the client answers.
//
//   client -> Meatspace   meatspace-client {"protocol":2,"release":3,"for":"<id>"}
//   Meatspace -> client   meatspace-host {"id":"<id>"}
//
// - Meatspace says nothing until it has the client's line: the shell that starts the client may read ahead, and what it
//   takes is lost to the client.
// - Whatever comes before either line is passed over: a banner or a shell's noise one way, the line that starts the
//   client the other way (an SSH key limited to `attach` starts it whatever it's asked).
// - `for`: the Meatspace this client belongs to, the first that connected. Another one goes no further.
//
// These lines never change but for new fields, so any two can tell whether they fit.

/**
 * The version of what's asked over the connection. It goes up when a client that wasn't updated couldn't do its work any
 * more, or not as safely: a session parameter that restricts an agent is one, as an older client drops what it doesn't
 * know (client/agent-rules.ts). A client with another one isn't used until it's installed again.
 */
export const PROTOCOL = 3;

export const ClientHello = z.object({
  protocol: z.number().int(),
  release: z.number().int().optional(),
  for: z.string().max(100).optional(),
});
export type ClientHello = z.infer<typeof ClientHello>;
export const HostHello = z.object({ id: z.string().min(1).max(100) });
export type HostHello = z.infer<typeof HostHello>;

export const CLIENT = "meatspace-client ";
const HOST = "meatspace-host ";

/** How much noise may come before the line, with the line itself. */
const MOST_BYTES = 64 * 1024;

export const say = (stream: Writable, mark: string, hello: object) =>
  stream.write(`\n${mark}${JSON.stringify(hello)}\n`);
export const sayClient = (stream: Writable, hello: ClientHello) => say(stream, CLIENT, hello);
export const sayHost = (stream: Writable, hello: HostHello) => say(stream, HOST, hello);

/** The other side's line; undefined if the stream ends first. What follows it stays to be read. */
export const hearClient = (stream: Readable, ms: number) => hear(stream, CLIENT, ClientHello, ms);
export const hearHost = (stream: Readable, ms: number) => hear(stream, HOST, HostHello, ms);

/** The other side's line after `mark`; undefined if the stream ends first. What follows it stays to be read. */
export async function hear<T>(
  stream: Readable,
  mark: string,
  schema: z.ZodType<T>,
  ms: number,
): Promise<T | undefined> {
  const late = new AbortController();
  let wake: () => void = () => undefined;
  const woken = () => wake();
  const events = ["readable", "end", "close", "error"];
  for (const event of events) stream.on(event, woken);
  let timedOut = false;
  void setTimeout(ms, undefined, { signal: late.signal }).then(
    () => {
      timedOut = true;
      wake();
    },
    () => undefined,
  );
  let got = Buffer.alloc(0);
  try {
    for (;;) {
      const more = new Promise<void>((resolve) => {
        wake = resolve;
      });
      const chunk = stream.read() as Buffer | null;
      if (chunk) {
        got = Buffer.concat([got, chunk]);
        const start = got.indexOf(`${mark}{`);
        const end = start < 0 ? -1 : got.indexOf(10, start);
        if (end >= 0) {
          if (end + 1 < got.length) stream.unshift(got.subarray(end + 1));
          return schema.parse(JSON.parse(got.subarray(start + mark.length, end).toString()));
        }
        if (got.length > MOST_BYTES) throw new Error("what's there says something else than Meatspace expects");
        continue;
      }
      if (stream.readableEnded || stream.destroyed) return undefined;
      if (timedOut) throw new Error("it didn't answer in time");
      await more;
    }
  } finally {
    late.abort();
    for (const event of events) stream.off(event, woken);
  }
}
