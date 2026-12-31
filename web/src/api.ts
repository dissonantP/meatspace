import { ZodError } from "@meatspace/shared";
import { atLink } from "./linked/address";

/** Thrown on a 401: the session is missing or expired, so the UI shows the login page. */
export class Unauthorized extends Error {
  constructor() {
    super("not logged in");
  }
}

/** Any other failed /api request, with the server's error message when it sent one. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** What the proxy in front of the server answers when the server didn't. */
const GATEWAY = [502, 503, 504];

/**
 * fetch() for /api routes: throws Unauthorized on a 401 and ApiError on any other failure. A failure the server
 * gave no message for gets a plain one, with the address and status in the console.
 */
export async function api(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(atLink(path), init);
  if (res.status === 401) throw new Unauthorized();
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    if (typeof body?.error === "string") throw new ApiError(body.error, res.status);
    console.warn(`${path}: ${res.status}`);
    const plain = GATEWAY.includes(res.status) ? "The server didn’t answer." : "The server couldn’t do that.";
    throw new ApiError(plain, res.status);
  }
  return res;
}

const sendJson = (method: string) => (path: string, body: unknown, headers?: Record<string, string>) =>
  api(path, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
export const postJson = sendJson("POST");
export const putJson = sendJson("PUT");
export const patchJson = sendJson("PATCH");
export const deleteJson = sendJson("DELETE");

/** What went wrong, in one line, for showing any caught error: a reply that isn't what the UI expects names the first field that's off. */
export function errorText(e: unknown): string {
  if (e instanceof ZodError) {
    const at = e.issues[0]?.path.join(".");
    return at ? `Unexpected reply from the server at ${at}` : "Unexpected reply from the server";
  }
  return e instanceof Error ? e.message : String(e);
}

/** The server didn't answer: the request never connected, or the proxy in front of it got no reply. */
export const isUnreachable = (e: unknown) =>
  e instanceof TypeError || (e instanceof ApiError && GATEWAY.includes(e.status));
