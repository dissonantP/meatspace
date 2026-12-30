import {
  LINK_API_BODY,
  LINK_PATH,
  type LinkAnswer,
  type LinkApiCall,
  linkApiRoute,
  readLinkEvent,
} from "@meatspace/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { plain, readAnswer } from "../machines/link";
import { LinkedError } from "./links";
import type { Others } from "./others";
import { changedEvents, type Event } from "./sse";

/** The most a JSON answer of the other side's may be. */
const MOST = 16 * 1024 * 1024;

/**
 * Text of the other side's without what would redraw or reorder what's around it: control and format characters, but
 * for newlines, tabs and the joiner emoji are made with.
 */
const clean = (value: unknown): unknown => {
  if (typeof value === "string") return value.replace(/(?![\n\r\t\u200D])[\p{Cc}\p{Cf}]/gu, "");
  if (Array.isArray(value)) return value.map(clean);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]));
};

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
async function checked(answer: Response, expected: LinkAnswer, name: string): Promise<Response> {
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
  if (expected === "events") {
    if (!answer.body) throw new LinkedError(`${name} sent no stream`, 409);
    return changedEvents(answer.body, cleanEvent);
  }
  if (expected === "nothing") {
    await answer.body?.cancel();
    return new Response(null, { status: status === 204 ? 204 : 202 });
  }
  const text = await readAnswer(answer, "a call", MOST);
  const read = expected.safeParse(text ? JSON.parse(text) : null);
  if (!read.success) throw new LinkedError(`update needed: ${name} answered in a way this one can't read`, 409);
  return Response.json(clean(read.data), { status: status as ContentfulStatusCode });
}

/** The API of a linked Meatspace for this one's user, under /api/linked/:id/api: the listed routes and no others. */
export const operateRoutes = (others: Pick<Others, "call" | "withdrawn">) =>
  new Hono().all("/:id/api/*", bodyLimit({ maxSize: LINK_API_BODY }), async (c) => {
    const id = c.req.param("id") as string;
    const url = new URL(c.req.url);
    const path = url.pathname.replace(/^.*?\/api\/linked\/[^/]+\/api\//, "");
    const method = c.req.method as LinkApiCall["method"];
    const route = linkApiRoute(method, path);
    if (!route) return c.json({ error: "that can't be done over a link" }, 404);
    const body = method === "GET" || method === "DELETE" ? undefined : await c.req.text();
    const { answer, name } = await others.call(id, { method, path, ...(body && { body }) }, c.req.raw.signal);
    const entry = method === "DELETE" && answer.ok ? route.params.entry : undefined;
    if (entry) others.withdrawn(id, decodeURIComponent(entry));
    return checked(answer, route.answer, name);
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
