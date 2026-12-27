import type * as acp from "@agentclientprotocol/sdk";
import schema from "@agentclientprotocol/sdk/schema/v1/schema.json" with { type: "json" };
import { z } from "zod";
import { ASYNC_TASK_METHOD, routeAsyncTasks, sessionNotificationOf } from "../agents/holder/unlisted-updates";

// ACP's own schema of what an agent says, for what comes from another machine: there the SDK has checked it already, but
// that machine may not be what it was. The SDK doesn't export what it checks with.

/**
 * The schema without what zod can't read. `not` only keeps an unknown kind apart from the known ones, and
 * `unevaluatedProperties` other fields out, which nothing here reads.
 */
const UNREADABLE = new Set(["not", "unevaluatedProperties"]);
const readable = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(readable);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => (UNREADABLE.has(k) ? [] : [[k, readable(v)]])));
};

const made = new Map<string, z.ZodType>();
/** Made when it's first needed: it takes a while, and only a server with other machines needs any. */
function named(name: keyof typeof schema.$defs): z.ZodType {
  let one = made.get(name);
  if (!one) {
    const { $defs } = readable(schema) as { $defs: object };
    one = z.fromJSONSchema({ $ref: `#/$defs/${name}`, $defs } as never);
    made.set(name, one);
  }
  return one;
}

/** Only checked: what comes out is what came in, with fields the schema doesn't know. */
const checked = <T>(name: keyof typeof schema.$defs) =>
  z.custom<T>((value) => named(name).safeParse(value).success, { error: `not a ${name}` });

const isUnlisted = (value: unknown) => {
  try {
    if (routeAsyncTasks({ method: "session/update", params: value as never }).method !== ASYNC_TASK_METHOD)
      return false;
    sessionNotificationOf(value);
    return true;
  } catch {
    return false;
  }
};
const Listed = checked<acp.SessionNotification>("SessionNotification");

type Checks = {
  Update: z.ZodType<acp.SessionNotification>;
  PermissionRequest: z.ZodType<acp.RequestPermissionRequest>;
  Question: z.ZodType<acp.CreateElicitationRequest>;
};
export const SessionUpdate: Checks = {
  Update: z.custom<acp.SessionNotification>((value) => isUnlisted(value) || Listed.safeParse(value).success, {
    error: "not a session update",
  }),
  PermissionRequest: checked<acp.RequestPermissionRequest>("RequestPermissionRequest"),
  Question: checked<acp.CreateElicitationRequest>("CreateElicitationRequest"),
};
