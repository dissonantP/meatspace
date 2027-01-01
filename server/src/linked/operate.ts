import {
  DocFile,
  LINK_API_BODY,
  LINK_PATH,
  type LinkAnswer,
  type LinkApiCall,
  LinkSite,
  linkApiRoute,
  readLinkEvent,
  type TrackerBoard,
} from "@meatspace/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { plain, readAnswer } from "../machines/link";
import { fileHeaders } from "../spaces/files";
import { capBoard } from "./cap-board";
import { clean } from "./clean";
import { LinkedError } from "./links";
import type { Others } from "./others";
import { changedEvents, type Event } from "./sse";

/** The most a JSON answer of the other side's may be. */
const MOST = 16 * 1024 * 1024;

/** An item that can't be read still takes its place, which the ones after it count from. */
const unread = (data: string) => {
  let event: { type?: unknown; index?: unknown; history?: unknown } | null;
  try {
    event = JSON.parse(data);
  } catch {
    return undefined;
  }
  const { type, index, history } = event ?? {};
  if (type !== "item" || typeof index !== "number" || !Number.isInteger(index) || index < 0) return undefined;
  const item = { kind: "error" as const, message: "Update Meatspace to see this" };
  return { type: "item" as const, index, history: history === true, item };
};

const cleanEvent = ({ data, id }: Event): Event | undefined => {
  const event = readLinkEvent(data) ?? unread(data);
  if (!event) return undefined;
  return { data: JSON.stringify(clean(event)), ...(id && /^[\w.:-]{1,100}$/.test(id) && { id }) };
};

/** An answer of the other side's as this one gives it to its own web app: checked, and with a type of its own saying. */
async function checked(
  answer: Response,
  expected: Exclude<LinkAnswer, "terminal">,
  name: string,
  asked: Asked,
): Promise<Response> {
  const status = answer.status;
  if (!answer.ok) {
    const said = await readAnswer(answer, "a call", 64 * 1024).then(
      () => undefined,
      (e) => plain((e as Error).message),
    );
    // Never 401, which would be this one's login.
    const given = status >= 400 && status < 600 && status !== 401 ? status : 502;
    return Response.json({ error: said ?? `${name} answered with ${status}` }, { status: given });
  }
  if (expected === "bytes") return bytes(answer, asked);
  if (expected === "events") {
    if (!answer.body) throw new LinkedError(`${name} sent no stream`, 409);
    return changedEvents(answer.body, cleanEvent);
  }
  if (expected === "nothing") {
    await answer.body?.cancel();
    return new Response(null, { status: status === 204 ? 204 : 202 });
  }
  const text = await readAnswer(answer, "a call", MOST).catch(() => {
    throw new LinkedError("that's too big to open over a link: download it instead", 413);
  });
  const said = text ? JSON.parse(text) : null;
  const read = expected.safeParse(said);
  if (!read.success) throw new LinkedError(`update needed: ${name} answered in a way this one can't read`, 409);
  // A file's text is kept as it is: saved again without some of its characters it would be changed.
  const taken = asked.boards ? capBoard(read.data as TrackerBoard) : read.data;
  const given = expected === DocFile ? taken : clean(taken);
  return Response.json(given, { status: status as ContentfulStatusCode });
}

type Asked = { path: string; download: boolean; head: boolean; boards: boolean };

/** A HEAD's length is in what the other side answers, as the file's own headers aren't passed on. */
const Length = z.object({ length: z.number().int().nonnegative() });

/**
 * A file's bytes from the other side, typed by this one from its name (an image, or else text), sandboxed like this
 * one's own files.
 */
async function bytes(answer: Response, { path, download, head }: Asked): Promise<Response> {
  const headers = new Headers({
    ...fileHeaders(decodeURIComponent(path), download),
    "x-content-type-options": "nosniff",
  });
  if (!head) return new Response(answer.body, { status: 200, headers });
  const said = Length.safeParse(JSON.parse((await readAnswer(answer, "a call", MOST)) || "null"));
  if (said.success) headers.set("content-length", String(said.data.length));
  return new Response(null, { status: 200, headers });
}

/** The API of a linked Meatspace for this one's user, under /api/linked/:id/api: the listed routes and no others. */
export const operateRoutes = (others: Pick<Others, "call" | "withdrawn" | "fresh" | "sitesAddress">) =>
  new Hono().all("/:id/api/*", bodyLimit({ maxSize: LINK_API_BODY }), async (c) => {
    const id = c.req.param("id") as string;
    const url = new URL(c.req.url);
    const path = url.pathname.replace(/^.*?\/api\/linked\/[^/]+\/api\//, "");
    const method = c.req.method as LinkApiCall["method"];
    const route = linkApiRoute(method, path);
    // A terminal's output, input and size are called by the WebSocket's side here alone (terminal-attach.ts).
    if (!route || route.answer === "terminal" || route.guard === "typed")
      return c.json({ error: "that can't be done over a link" }, 404);
    const bare = method === "GET" || method === "HEAD" || method === "DELETE";
    const body = bare ? undefined : await c.req.text();
    const ifMatch = c.req.header("if-match");
    const call = { method, path: `${path}${url.search}`, ...(body && { body }), ...(ifMatch && { ifMatch }) };
    // The board of all spaces is read for as long as the Tracker is open, whatever its machines are doing.
    const boards = route.guard === "boards";
    const { answer, name } = await others.call(id, call, c.req.raw.signal, boards);
    const entry = method === "DELETE" && answer.ok ? route.params.entry : undefined;
    if (entry) others.withdrawn(id, decodeURIComponent(entry));
    // The mark is in the list of its spaces, which is read now and then: read again, so it shows at once.
    if (route.guard === "needs-you" && answer.ok) await others.fresh(id);
    const download = url.searchParams.has("download");
    const given = await checked(answer, route.answer, name, { path, download, head: method === "HEAD", boards });
    if (route.guard !== "site" || !given.ok) return given;
    // Asked even without the user's address: one that can't be opened at all says so, not to type an address.
    const address = others.sitesAddress(id);
    if (!address) return c.json({});
    // The other side says the path, checked to be one, and where it is unless the user here typed that.
    const { path: there } = LinkSite.parse(await given.json());
    if (there.split("/")[3] !== decodeURIComponent(route.params.space ?? ""))
      throw new LinkedError(`${name} answered for another space`, 409);
    return c.json({ url: `${address}${there}` }, 200, { "cache-control": "no-store" });
  });

export const callInit = (call: LinkApiCall, signal?: AbortSignal) => ({
  path: `${LINK_PATH}/api`,
  init: {
    method: "POST",
    body: JSON.stringify(call),
    headers: { "content-type": "application/json" },
    ...(signal && { signal }),
  },
});
