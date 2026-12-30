import type { Readable, Writable } from "node:stream";
import { z } from "zod";
import { hear, say } from "../machines/hello";

// How a link's two Meatspaces start talking over one of its pipes. The side that dials has run the other's link command
// there (linked/serve.ts), so its stdin and stdout reach the other's server:
//
//   command -> server  meatspace-link-to {"link":"<the accepting side's id of the link>"}
//   server -> dialer   meatspace-link {"protocol":1,"id":"<its Meatspace>"}
//   dialer -> server   meatspace-link-dialer {"id":"<its Meatspace>","pipe":"ask"}
//
// Then comes HTTP/2: on an `ask` pipe the dialer asks and the server answers, on a `serve` pipe the other way round, so
// that both can ask while only one has to be reachable.
//
// A side that has no link yet sends `meatspace-link-to {"request":{…}}` through `… request` and reads
// `meatspace-link-requested {"state":…}` (linked/requests.ts).
//
// The dialer says nothing until it has the server's line: a plain shell, where the command wasn't restricted, would read
// it as commands. These lines never change but for new fields.

export const LINK_PROTOCOL = 1;

const TO = "meatspace-link-to ";
const SERVER = "meatspace-link ";
const DIALER = "meatspace-link-dialer ";
const REQUESTED = "meatspace-link-requested ";

const Id = z.string().regex(/^[A-Za-z0-9-]{1,100}$/);
/** Instead of naming its link, a Meatspace can ask for one, or (`check`) how what it asked stands, or take it back. */
const Request = z.object({
  id: Id,
  name: z.string().max(200),
  key: z.string().max(400),
  check: z.boolean(),
  /** With `check`: the link is removed over there, so what it asked is dropped. One from before only checks. */
  withdraw: z.boolean().optional(),
});
export type LinkRequested = z.infer<typeof Request>;
export const ToHello = z.union([z.object({ link: Id }), z.object({ request: Request })]);
export const Requested = z.object({ state: z.enum(["waiting", "linked", "gone"]) });
export type Requested = z.infer<typeof Requested>;
export const ServerHello = z.object({ protocol: z.number().int(), id: Id });
export const DialerHello = z.object({ id: Id, pipe: z.enum(["ask", "serve"]) });
export type Pipe = z.infer<typeof DialerHello>["pipe"];

export const sayTo = (stream: Writable, link: string) => say(stream, TO, { link });
export const sayServer = (stream: Writable, id: string) => say(stream, SERVER, { protocol: LINK_PROTOCOL, id });
export const sayDialer = (stream: Writable, id: string, pipe: Pipe) => say(stream, DIALER, { id, pipe });

export const requestLine = (request: LinkRequested) => `\n${TO}${JSON.stringify({ request })}\n`;
export const sayRequested = (stream: Writable, state: Requested["state"]) => say(stream, REQUESTED, { state });
export const hearRequested = (stream: Readable, ms: number) => hear(stream, REQUESTED, Requested, ms);
export const hearTo = (stream: Readable, ms: number) => hear(stream, TO, ToHello, ms);
export const hearServer = (stream: Readable, ms: number) => hear(stream, SERVER, ServerHello, ms);
export const hearDialer = (stream: Readable, ms: number) => hear(stream, DIALER, DialerHello, ms);
