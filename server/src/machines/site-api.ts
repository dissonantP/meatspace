import { z } from "zod";
import { Failure } from "./work-api";

// What the server asks a client for about a space's Site (../site/runner.ts). The space's folder, the site folder in it
// and the name of what runs are in the query (`Runs`):
//
//   POST /work/site/handler   a request for the handler, as `HandlerRequest`; answered with a `HandlerAnswer`
//   POST /work/site/command   runs the command with the body on its stdin; answered with its output as it comes
//   GET  /work/site/command   the output of its latest run
//
// The client runs only what's in the machine's own files, found the way it would be on the server's machine, and handlers only where Node can keep them off the network.

export const Runs = z.object({ root: z.string().startsWith("/"), site: z.string().min(1), name: z.string().min(1) });
export type Runs = z.infer<typeof Runs>;

const Headers = z.array(z.tuple([z.string(), z.string()]));

export const HandlerRequest = z.object({
  url: z.url(),
  method: z.string(),
  headers: Headers,
  body: z.base64().optional(),
});
export type HandlerRequest = z.infer<typeof HandlerRequest>;

/** What one request to a handler may tell its agent. */
export const MOST_MESSAGES = 20;
const MOST_CHARS = 100_000;
export const HandlerMessage = z.string().max(MOST_CHARS);

/** What the handler answered, or how it failed, and the messages it had for its space's agent until then. */
export const HandlerAnswer = z.object({
  messages: z.array(HandlerMessage).max(MOST_MESSAGES),
  answer: z.union([
    Failure,
    z.object({ status: z.number().int().min(200).max(599), headers: Headers, body: z.base64() }),
  ]),
});
export type HandlerAnswer = z.infer<typeof HandlerAnswer>;
