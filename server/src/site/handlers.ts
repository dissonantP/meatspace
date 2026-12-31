import { type ChildProcess, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ended, started } from "./processes";

/**
 * What a handler can do beyond answering its request, all of it done here in the server: read,
 * write and list files in its own space's folder (paths from that folder), and send its space's
 * agent a message, which waits in the agent's queue like any other; the handler doesn't wait for a reply.
 */
export type HandlerSpace = {
  read: (path: string) => Promise<string>;
  write: (path: string, text: string) => Promise<void>;
  list: (dir: string) => Promise<unknown>;
  send: (text: string) => Promise<unknown>;
};

/** How a site works, for its agent (the whoami tool). */
export const SITE_HOWTO =
  "Pages are the files in the site folder, served at the permalink (a folder's index.html for the folder) behind the app's login. " +
  "A request to <permalink>handlers/<name> runs handlers/<name>.js, an ES module whose default export is an async function taking " +
  "{ request, files, agent }: request is a web Request; files.read(path), files.write(path, text) and files.list(dir) work on files in " +
  "your space's folder (paths from it); agent.send(text) puts a message in your queue, and the handler doesn't wait for your reply. " +
  "It returns a Response, something to send as JSON, or nothing. Each request runs in a fresh process that can read only the site " +
  "folder: no other files, network, processes or environment. " +
  "For anything that needs those, list a command in commands.json in the site folder: " +
  '{"build": {"run": ["scripts/build.sh", "--fast"], "timeoutSeconds": 600}}. ' +
  "A POST from a page to <permalink>commands/build runs it in your space's folder, as you would (no shell reads `run`), with the request's " +
  'body on its stdin and never on its command line. The answer streams a line of JSON for each piece of output, {"stdout": "…"} or ' +
  '{"stderr": "…"}, and ends with {"exit": 0} (null with "signal", "timedOut" or "error" if it was ended or couldn\'t start). It goes on if ' +
  "the page closes; a GET gives the latest run's output, its last 1 MB. What it leaves in the background is ended with it. While it runs another POST gets a 409, unless it has " +
  '"overlap": true.';

/** Added for a site on Meatspace's machine that a linked Meatspace's user can open (see ../linked/sites.ts). */
export const LINKED_SITE_HOWTO =
  " It's also opened over a link, so use relative paths: over a link a Site has no Meatspace API, chat embed or cookies.";

/** What's different for a site on another machine, whose pages have an origin of their own (see address.ts). */
export const ISOLATED_SITE_HOWTO =
  " This machine isn't Meatspace's own, so the site's pages are kept apart: localStorage and sessionStorage work (that machine keeps them, shared by every " +
  "browser that opens the site, and they don't move with the space), but they have no cookies or IndexedDB, can't " +
  "call Meatspace's API or embed its chat, and the permalink leads to a longer address, on another host, that changes. So link and fetch within the site by " +
  "relative paths, never the permalink's. A link to anything else needs " +
  'target="_blank". A handler sees only the request\'s content type, accept headers and user agent, and can send 20 messages at most, ' +
  "which reach you as the site's, not the user's; " +
  "of its answer's headers only the usual ones get through (content type and disposition, caching, location), not your own.";

const CALLS: unknown[] = ["read", "write", "list", "send"] satisfies (keyof HandlerSpace)[];

/** Messages between the server and a handler's process. */
type ToHandler =
  | {
      type: "run";
      file: string;
      request: { url: string; method: string; headers: [string, string][]; body?: Uint8Array };
    }
  | { type: "result"; id: number; value?: unknown; error?: string };
type FromHandler =
  | { type: "call"; id: number; name: keyof HandlerSpace; args: string[] }
  | { type: "done"; status: number; headers: [string, string][]; body: Uint8Array<ArrayBuffer> }
  | { type: "failed"; error: string };

/** About the connection to whoever asked rather than the answer, and set anew for it. */
const NOT_THE_HANDLERS = ["connection", "keep-alive", "transfer-encoding", "upgrade", "content-length"];

/** What a handler answered, as a response. It can't set the app's cookies. */
export function answerOf({
  status,
  headers,
  body,
}: Pick<Extract<FromHandler, { type: "done" }>, "status" | "headers" | "body">) {
  const res = new Response(body.length ? body : null, { status, headers });
  for (const name of ["set-cookie", ...NOT_THE_HANDLERS]) res.headers.delete(name);
  return res;
}

/** The handlers' processes still running, which end with the server: one stuck in a loop never sees it go. */
const running = new Set<ChildProcess>();
process.on("exit", () => {
  for (const child of running) child.kill();
});

/**
 * Runs the handler file `file` (a module whose default export takes `{ request, files, agent }` and
 * returns a Response, something to send as JSON, or nothing) on `request`, in a process of its own
 * made for this one request, so a change to it shows on the next one. Node's permission model keeps
 * it to its job: it reads only the site folder (to load the handler and what it imports), can't
 * write files, start processes or reach the network, and gets no environment; what it does to its
 * space goes through `space`. That's a scope, not a security boundary (a symlink in the site folder
 * or a signal gets past it): a site is as trusted as the app (06). A request that's abandoned ends it.
 */
export async function runHandler(site: string, file: string, request: Request, space: HandlerSpace): Promise<Response> {
  const body = ["GET", "HEAD"].includes(request.method) ? undefined : new Uint8Array(await request.arrayBuffer());
  const child = spawn(
    process.execPath,
    ["--permission", `--allow-fs-read=${realpathSync(site)}`, "--input-type=module", "-e", HANDLER_PROCESS],
    { cwd: site, env: {}, stdio: ["ignore", "inherit", "inherit", "ipc"], serialization: "advanced" },
  );
  const send = (m: ToHandler) => child.connected && child.send(m);
  running.add(child);
  started(child.pid);
  child.once("exit", () => ended(child.pid));
  const end = () => {
    child.kill();
    running.delete(child);
  };
  request.signal.addEventListener("abort", end);
  try {
    return await new Promise<Response>((resolve, reject) => {
      child.on("error", reject);
      // Not on exit, which can come before its last message is read: the channel closes only after it.
      child.on("disconnect", () => reject(new Error("the handler stopped without answering")));
      // The handler's code can send anything on the channel too: what doesn't make sense fails the request, never the server.
      child.on("message", (m: FromHandler) => {
        try {
          if (m.type === "done") {
            resolve(answerOf(m));
          } else if (m.type === "failed") reject(new Error(String(m.error)));
          else if (m.type === "call" && CALLS.includes(m.name))
            Promise.resolve()
              .then(() => (space[m.name] as (...a: unknown[]) => unknown)(...m.args))
              .then(
                (value) => send({ type: "result", id: m.id, value }),
                (e: Error) => send({ type: "result", id: m.id, error: e.message }),
              );
          else reject(new Error("the handler sent something that isn't an answer"));
        } catch (e) {
          reject(e);
        }
      });
      send({
        type: "run",
        file: pathToFileURL(file).href,
        // Not the login: the handler has no use for it.
        request: {
          url: request.url,
          method: request.method,
          headers: [...request.headers].filter(([k]) => k !== "cookie"),
          body,
        },
      });
    });
  } finally {
    request.signal.removeEventListener("abort", end);
    end();
  }
}

/**
 * The handler's process, sent to it as source (so it uses only what Node has built in, whatever
 * builds the server): it runs the handler on the request it's sent, passes its calls on `files` and
 * `agent` to the server, and sends back the response.
 */
const HANDLER_PROCESS = `
let next = 0;
const waiting = new Map();
const reply = (m) => process.send(m, () => process.exit(0));
const call = (name) => (...args) => new Promise((resolve, reject) => {
  const id = next++;
  waiting.set(id, { resolve, reject });
  process.send({ type: "call", id, name, args });
});
process.on("message", async (m) => {
  if (m.type === "result") {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error === undefined) w.resolve(m.value);
    else w.reject(new Error(m.error));
    return;
  }
  try {
    const { default: handle } = await import(m.file);
    const request = new Request(m.request.url, m.request);
    const files = { read: call("read"), write: call("write"), list: (dir = "") => call("list")(dir) };
    const out = await handle({ request, files, agent: { send: call("send") } });
    const res = out instanceof Response ? out : out === undefined ? new Response(null, { status: 204 }) : Response.json(out);
    reply({ type: "done", status: res.status, headers: [...res.headers], body: new Uint8Array(await res.arrayBuffer()) });
  } catch (e) {
    reply({ type: "failed", error: e instanceof Error ? e.message : String(e) });
  }
});
`;
