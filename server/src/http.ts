import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import type { ZodType } from "zod";

/**
 * Middleware that checks the request's JSON body against `schema` and puts it in `c.var.body`; a bad
 * body, or a missing one unless `whenMissing` stands in for it, is a ZodError. The middleware keeps
 * its schema, for the route list (routes.ts) to say what each route takes.
 */
export const withBody = <T>(schema: ZodType<T>, whenMissing?: unknown) =>
  Object.assign(
    createMiddleware<{ Variables: { body: T } }>(async (c, next) => {
      c.set("body", schema.parse(await c.req.json().catch(() => whenMissing)));
      await next();
    }),
    { bodySchema: schema },
  );

/** As withBody, for the query string: checked against `schema` and put in `c.var.query`. */
export const withQuery = <T>(schema: ZodType<T>) =>
  Object.assign(
    createMiddleware<{ Variables: { query: T } }>(async (c, next) => {
      c.set("query", schema.parse(c.req.query()));
      await next();
    }),
    { querySchema: schema },
  );

/** The `:id` path param checked against `schema`; a bad one is a 400 rather than a missing thing. */
export const idParam = (c: Context, schema: ZodType, noun: string) => {
  const id = c.req.param("id");
  if (!schema.safeParse(id).success) throw new HTTPException(400, { message: `invalid ${noun} id` });
  return id as string;
};

/** The version an update or delete loaded, from If-Match (bare or as a quoted ETag). Required. */
export const ifMatch = (c: Context, noun: string) => {
  const header = c.req.header("if-match");
  if (!header) throw new HTTPException(428, { message: `If-Match with the ${noun}'s version is required` });
  return header
    .trim()
    .replace(/^W\//, "")
    .replace(/^"(.*)"$/, "$1");
};

/** JSON of something versioned, with its version as ETag. */
export const withEtag = (c: Context, value: { version: string }, status: 200 | 201 = 200): Response => {
  c.header("etag", `"${value.version}"`);
  return c.json(value, status);
};
