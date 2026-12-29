import { z } from "zod";

// `GET /writer` says which agent CLIs the machine can write with now. `POST /writer`: has an agent CLI on the machine write one text, for Meatspace's background work (../background). The
// server names no command: the client runs the CLI its own way, with no tools. It answers with the text, or with a word
// of a fixed list, never with what the CLI said, which could quote a login.

/** The prompt at its largest, as JSON, with room to spare. */
export const WRITER_BODY_BYTES = 4 * 1024 * 1024;

export const WriteRequest = z.object({
  cli: z.enum(["claude", "codex"]),
  // It goes in the CLI's arguments: never one that reads as an option.
  model: z.string().regex(/^[A-Za-z0-9][\w.:/[\]-]{0,99}$/),
  prompt: z.string(),
  /** The prompt asks to judge a text, not to write one. A client that doesn't know this writes all the same. */
  judging: z.boolean().optional(),
  timeoutSeconds: z
    .number()
    .positive()
    .max((2 ** 31 - 1) / 1000),
});
export type WriteRequest = z.infer<typeof WriteRequest>;

const Refusal = z.enum(["not-found", "not-logged-in", "api-key"]);
export type Refusal = z.infer<typeof Refusal>;

/** `why`: why Claude can't, if it can't. */
export const WriterState = z.object({ ready: z.array(WriteRequest.shape.cli), why: Refusal.optional() });
export type WriterState = z.infer<typeof WriterState>;

export const WriteAnswer = z.union([
  z.object({ text: z.string() }),
  z.object({ unavailable: Refusal }),
  z.object({ failed: z.enum(["stopped", "exit", "empty"]) }),
]);
export type WriteAnswer = z.infer<typeof WriteAnswer>;
