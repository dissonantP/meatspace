import { z } from "zod";

/** The app's own HTTP API as agents reach it: in process, as the session whose token a request carries. */
export type AppApi = {
  fetch: (req: Request) => Response | Promise<Response>;
  tokenOf: (sessionId: string) => string;
};

/** A request an agent makes to the app's API. */
export const ApiCall = {
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().startsWith("/api/").describe("the route's path with its params filled in, and any query string"),
  body: z.unknown().optional().describe("the JSON body, for a route that takes one"),
  ifMatch: z
    .string()
    .optional()
    .describe("the version (ETag) you read, which updates and deletes of versioned things need"),
};
export const ApiCallRequest = z.object(ApiCall);
export type ApiCallRequest = z.infer<typeof ApiCallRequest>;

/**
 * Makes the request to the app as session `sessionId`, with its token, and returns the status, the ETag if any, and
 * the body (parsed when it's JSON). Streams (SSE) don't end, so they're closed and not read.
 */
export async function callApi(api: AppApi, sessionId: string, { method, path, body, ifMatch }: ApiCallRequest) {
  const url = new URL(path, "http://meatspace");
  if (!url.pathname.startsWith("/api/")) throw new Error("only paths under /api/ can be called");
  const res = await api.fetch(
    new Request(url, {
      method,
      headers: {
        authorization: `Bearer ${api.tokenOf(sessionId)}`,
        ...(body !== undefined && { "content-type": "application/json" }),
        ...(ifMatch && { "if-match": ifMatch }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const etag = res.headers.get("etag");
  const head = { status: res.status, ...(etag && { etag }) };
  if (res.headers.get("content-type")?.startsWith("text/event-stream")) {
    await res.body?.cancel();
    return { ...head, body: "this route streams events, which can't be read here" };
  }
  const text = await res.text();
  return {
    ...head,
    ...(text && { body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text }),
  };
}
