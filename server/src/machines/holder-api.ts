import { AGENT_CLIS, type AgentCliId } from "@meatspace/shared";
import { z } from "zod";
import type { CommandBody, ToHolder } from "../agents/holder/protocol";

// The client's requests about what runs the agents there, on a machine whose client has this (it says so in its status).
// One request is one attachment to it, both ways, a JSON value a line; when it ends the agents go on. Whether they also
// go on without the client is up to the machine: they do where what runs them is a process of its own.
//
//   POST   /holder   body: what the server sends (ToHolder); answer: what's there (Head), as many lines of events as
//                    that says, then what the holder says (HolderMessage)
//   DELETE /holder   ends it and every agent in it; answers once it's gone. Its next one starts by itself
//
// Neither side takes the other's word: the client makes each command anew from what it knows of here
// (client/held-agents.ts), and the server checks all that comes (holder-says.ts).

export const HOLDER = "/holder";

/** One line at most: a prompt with its attachments, or what an agent's tool gave. */
export const LONGEST_LINE = 64 * 1024 * 1024;

// Shared with what comes back (holder-says.ts).
export const Id = z.string().min(1).max(200);
export const Cli = z.enum(Object.keys(AGENT_CLIS) as [AgentCliId, ...AgentCliId[]]);
export const Json = z.record(z.string(), z.unknown());
export const N = z.number().int().min(0);
const inSession = { adapter: Id, session: Id };

const Text = z.string().optional();
const Prompt = z.array(z.looseObject({ type: z.string(), text: Text, uri: Text }));
export type Prompt = z.infer<typeof Prompt>;

/** The options Meatspace sets. An adapter has others, the permission mode among them. */
export const OPTIONS = ["model", "effort", "reasoning_effort"] as const;

export const Failure = z.object({
  message: z.string(),
  code: z.number().optional(),
  data: z.unknown().optional(),
  lost: z.literal(true).optional(),
});

const Permission = z.object({
  outcome: z.discriminatedUnion("outcome", [
    z.object({ outcome: z.literal("cancelled") }),
    z.object({ outcome: z.literal("selected"), optionId: z.string() }),
  ]),
});
const Elicitation = z.object({ action: z.enum(["accept", "decline", "cancel"]), content: Json.nullish() });
export const Answer = z.union([Permission, Elicitation]);

const bodies = {
  adapter_start: { cli: Cli, clientCapabilities: Json },
  adapter_stop: { adapter: Id },
  adapter_request: { adapter: Id, method: z.string(), params: z.unknown() },
  start: { adapter: Id, params: Json },
  load: { adapter: Id, params: Json },
  close: inSession,
  prompt: { ...inSession, prompt: Prompt },
  steer: { ...inSession, prompt: Prompt },
  cancel: inSession,
  set_mode: { ...inSession, modeId: z.string() },
  set_option: { ...inSession, configId: z.string(), value: z.string() },
  answer: { session: Id, request: Id, answer: Answer },
  tool_notify: { call: Id, method: z.string(), params: Json.nullish() },
  tool_answer: { call: Id, outcome: z.union([z.object({ failed: Failure }), Json]) },
} satisfies Record<CommandBody["type"], z.ZodRawShape>;

const Command = z.discriminatedUnion("type", [
  z.object({ id: Id, type: z.literal("adapter_start"), ...bodies.adapter_start }),
  z.object({ id: Id, type: z.literal("adapter_stop"), ...bodies.adapter_stop }),
  z.object({ id: Id, type: z.literal("adapter_request"), ...bodies.adapter_request }),
  z.object({ id: Id, type: z.literal("start"), ...bodies.start }),
  z.object({ id: Id, type: z.literal("load"), ...bodies.load }),
  z.object({ id: Id, type: z.literal("close"), ...bodies.close }),
  z.object({ id: Id, type: z.literal("prompt"), ...bodies.prompt }),
  z.object({ id: Id, type: z.literal("steer"), ...bodies.steer }),
  z.object({ id: Id, type: z.literal("cancel"), ...bodies.cancel }),
  z.object({ id: Id, type: z.literal("set_mode"), ...bodies.set_mode }),
  z.object({ id: Id, type: z.literal("set_option"), ...bodies.set_option }),
  z.object({ id: Id, type: z.literal("answer"), ...bodies.answer }),
  z.object({ id: Id, type: z.literal("tool_notify"), ...bodies.tool_notify }),
  z.object({ id: Id, type: z.literal("tool_answer"), ...bodies.tool_answer }),
]);

/** What the server sends: a field that isn't here doesn't get through. */
export const Sent = z.union([
  z.object({ command: Command }),
  z.object({ confirm: z.object({ session: Id, n: N }) }),
]) as z.ZodType<ToHolder>;
/** A command the client may not know: its id is enough to say so. */
export const UnknownCommand = z.object({ command: z.object({ id: Id, type: z.string().max(100) }) });

/** Each line of a stream, in order; fails on one that's too long. */
export async function* linesOf(stream: AsyncIterable<Uint8Array>, longest = LONGEST_LINE): AsyncGenerator<string> {
  let partial: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    let rest = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
      if (size + end > longest) throw new TooLongError("a message is too long");
      const line = Buffer.concat([...partial, rest.subarray(0, end)]).toString();
      partial = [];
      size = 0;
      rest = rest.subarray(end + 1);
      if (line.trim()) yield line;
    }
    size += rest.length;
    if (size > longest) throw new TooLongError("a message is too long");
    if (rest.length) partial.push(rest);
  }
}

export class TooLongError extends Error {}
