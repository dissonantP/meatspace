import { z } from "zod";
import type { Attached, HolderMessage, SessionEvent } from "../agents/holder/protocol";
import { Answer, Cli, Failure, Id, Json, N } from "./holder-api";
import { SessionUpdate } from "./session-updates";

// What a machine says of its agents (see ./holder-api.ts), checked: it's all another machine's word.

const Outcome = z.union([z.object({ error: Failure }), z.object({ result: z.unknown() })]);
const Done = { command: Id, kind: z.string(), outcome: Outcome };
const { PermissionRequest, Question, Update } = SessionUpdate;
const Request = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("permission"), params: PermissionRequest }),
  z.object({ kind: z.literal("question"), params: Question }),
]);

const inEvent = { adapter: Id, session: Id, n: N };
/** Something that happened in a session, as a machine says it. */
export const Event = z.union([
  z.object({ ...inEvent, type: z.literal("update"), update: Update, replay: z.literal(true).optional() }),
  z.object({ ...inEvent, type: z.literal("request"), request: Id }).and(Request),
  z.object({ ...inEvent, type: z.literal("answered"), request: Id, answer: Answer }),
  z.object({ ...inEvent, type: z.literal("withdrawn"), request: Id }),
  z.object({ ...inEvent, type: z.literal("done"), ...Done }),
  z.object({ ...inEvent, type: z.literal("gone"), reason: z.string(), lost: z.literal(true).optional() }),
]) as unknown as z.ZodType<SessionEvent>;

const ToolCall = z.object({
  type: z.literal("tool_call"),
  call: Id,
  server: Id,
  context: z.looseObject({ serverId: z.string(), method: z.string(), params: Json.nullish() }),
});

/** What the holder says, as a machine passes it on. */
export const Said = z.union([
  z.object({ type: z.literal("event"), event: Event }),
  z.object({ type: z.literal("done"), ...Done }),
  z.object({
    type: z.literal("adapter_gone"),
    adapter: Id,
    reason: z.string(),
    lost: z.literal(true).optional(),
    events: z.array(Event),
  }),
  z.object({
    type: z.literal("adapter_exited"),
    adapter: Id,
    status: z.object({ exitCode: z.number().optional(), signal: z.string().max(100).optional() }),
  }),
  ToolCall,
  z.object({ type: z.literal("tool_answered"), call: Id }),
  z.object({ type: z.literal("tool_call_gone"), call: Id }),
]) as unknown as z.ZodType<HolderMessage>;

/** What's there, with how many lines of events follow in place of them. */
export const Head: z.ZodType<Head> = z.object({
  protocol: z.number().int(),
  holder: Id,
  pid: z.number().int(),
  generation: z.number().int(),
  updateWaits: z.number().optional(),
  snapshot: z.object({
    adapters: z.array(z.object({ adapter: Id, cli: Cli, ready: z.boolean() })),
    sessions: z.array(
      z.object({
        session: Id,
        adapter: Id,
        n: N,
        dropped: N.optional(),
        mode: z.string().optional(),
        prompt: Id.optional(),
        loading: z.literal(true).optional(),
        tools: z.array(Id),
        running: z.array(Id),
      }),
    ),
    requests: z.array(z.object({ request: Id, session: Id }).and(Request)),
    calls: z.array(ToolCall),
  }),
  events: N,
}) as unknown as z.ZodType<Head>;
export type Head = Omit<Attached, "events" | "packages"> & {
  events: number;
  /** When a newer version of it was installed there (ms), if one waits to take over. */
  updateWaits?: number | undefined;
};
