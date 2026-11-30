import type { Hono } from "hono";
import { findTargetHandler } from "hono/utils/handler";
import { type ZodType, z } from "zod";

/**
 * A route of the app's API, for agents to find: its method, its path (`:name` for a path param), and the JSON Schemas
 * of its query string and the JSON body it takes.
 */
export type ApiRoute = { method: string; path: string; query?: unknown; body?: unknown };

/**
 * The app's API routes, from what is mounted under /api, each with the JSON Schemas of its query and body if it takes
 * them (see withQuery and withBody). Middleware for every path (`*`) and the routes `leaveOut` picks aren't listed.
 */
export function routeList(
  app: Hono,
  leaveOut: (route: { method: string; path: string; handlers: unknown[] }) => boolean,
): ApiRoute[] {
  const routes = new Map<string, unknown[]>();
  for (const { method, path, handler } of app.routes) {
    if (method === "ALL" || !path.startsWith("/api/") || path.endsWith("*")) continue;
    const key = `${method} ${path}`;
    // A sub-app's handlers are wrapped in its error handler.
    routes.set(key, [...(routes.get(key) ?? []), findTargetHandler(handler)]);
  }
  return [...routes].flatMap(([key, handlers]) => {
    const [method = "", path = ""] = key.split(" ");
    if (leaveOut({ method, path, handlers })) return [];
    const schema = (key: "querySchema" | "bodySchema") => {
      const found = handlers.map((h) => (h as Partial<Record<typeof key, ZodType>>)[key]).find(Boolean);
      return found && z.toJSONSchema(found, { io: "input", unrepresentable: "any" });
    };
    const [query, body] = [schema("querySchema"), schema("bodySchema")];
    return [{ method, path, ...(query && { query }), ...(body && { body }) }];
  });
}
