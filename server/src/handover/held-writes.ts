import type { HonoRequest } from "hono";
import { createMiddleware } from "hono/factory";
import type { SpaceStore } from "../spaces/store";

/**
 * `handover` gives up and removes, and `linked` names spaces of the other Meatspace, which may have the same ids. Pins
 * and notification settings are the user's own view and name many spaces at once: an old copy must be able to leave
 * them. `speech` takes sound, and its timings only name where they were measured.
 */
const NOT_A_WRITE_TO_A_SPACE = /^\/api\/(handover|linked|settings\/pins|notifications|speech)\b/;

/** A file, for the space its path names. Its route limits its size by reading it, which works once: not read here. */
const FILE_BODY = /\/attachments$/;

/**
 * A space that's being or was handed over is read, not written: refuses every write that names it, or an agent,
 * schedule, task or subscription of it, in its path, query or JSON body, whichever part of the API takes it.
 * `spacesOf` says whose a name is.
 */
export const heldWrites = (spaces: SpaceStore | undefined, spacesOf: (name: string) => (string | undefined)[]) =>
  createMiddleware(async (c, next) => {
    const { method, path } = c.req;
    if (!spaces || method === "GET" || method === "HEAD" || NOT_A_WRITE_TO_A_SPACE.test(path)) return next();
    // With nothing held, as almost always, nothing of the request is read.
    if (!spaces.list().some((s) => spaces.held(s.id))) return next();
    const body = FILE_BODY.test(path) ? undefined : await jsonOf(c.req);
    for (const name of [...path.split("/").map(decoded), ...Object.values(c.req.query()), ...strings(body)]) {
      for (const space of [name, ...spacesOf(name)]) {
        const why = space && spaces.held(space);
        if (why) return c.json({ error: why }, 409);
      }
    }
    await next();
  });

/**
 * The body, if it's JSON, whatever it says it is: routes read it so. Read as bytes, which the route can still have as
 * anything.
 */
const jsonOf = async (req: HonoRequest) => {
  try {
    return JSON.parse(new TextDecoder().decode(await req.arrayBuffer())) as unknown;
  } catch {
    return undefined;
  }
};

/** A part of a path as the route reads it; one that can't be decoded is as it is. */
const decoded = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

const strings = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  if (!value || typeof value !== "object") return [];
  return [...Object.keys(value), ...Object.values(value).flatMap(strings)];
};
