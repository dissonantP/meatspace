import { Hono } from "hono";
import { withBody, withQuery } from "../http";
import { type HandlerAnswer, HandlerMessage, HandlerRequest, MOST_MESSAGES, Runs } from "../machines/site-api";
import { failureOf } from "../machines/work-api";
import { type SiteRunner, siteRunner } from "../site/runner";
import type { SpaceFiles } from "../spaces/space-files";

/**
 * The requests in ../machines/site-api.ts. A handler works on the space's files as the server could (`files`): the
 * server may have written the handler itself. A command is only what the machine's own commands.json lists.
 */
export function siteWorkRoutes(folderOf: (root: string) => string, files: (root: string) => SpaceFiles) {
  const runner = ({ root, site }: Runs) => siteRunner(files(root), folderOf(root), site);
  const output = (body: ReadableStream<Uint8Array>) =>
    new Response(body, { headers: { "content-type": "application/x-ndjson" } });

  return new Hono()
    .onError((e, c) => c.json(failureOf(e), 400))
    .post("/handler", withQuery(Runs), withBody(HandlerRequest), async (c) => {
      const messages: string[] = [];
      const answer = await handled(runner(c.var.query), c.var.query.name, c.var.body, c.req.raw.signal, messages);
      return c.json({ messages, answer } satisfies HandlerAnswer);
    })
    .post("/command", withQuery(Runs), async (c) => {
      const input = new Uint8Array(await c.req.arrayBuffer());
      return output(await runner(c.var.query).command(c.var.query.name, input));
    })
    .get("/command", withQuery(Runs), async (c) => output(await runner(c.var.query).latestRun(c.var.query.name)));
}

/** Whether a handler's process can be kept off the network here: Node's permission sandbox only covers that from 25 on. */
const keepsOffNetwork = () => process.allowedNodeEnvironmentFlags.has("--allow-net");

/** The handler's answer, or how it failed; what it says to its agent goes in `messages`. */
async function handled(
  runner: SiteRunner,
  name: string,
  { url, method, headers, body }: HandlerRequest,
  signal: AbortSignal,
  messages: string[],
): Promise<HandlerAnswer["answer"]> {
  try {
    if (!keepsOffNetwork())
      throw new Error(`a Site's handlers need Node 25 or newer there, and it has ${process.version}`);
    const request = new Request(url, { method, headers, signal, ...(body && { body: Buffer.from(body, "base64") }) });
    const res = await runner.handler(name, request, async (text) => {
      if (messages.length >= MOST_MESSAGES) throw new Error(`a handler can send ${MOST_MESSAGES} messages at most`);
      messages.push(HandlerMessage.parse(text));
    });
    const answered = Buffer.from(await res.arrayBuffer()).toString("base64");
    return { status: res.status, headers: [...res.headers], body: answered };
  } catch (e) {
    return failureOf(e);
  }
}
