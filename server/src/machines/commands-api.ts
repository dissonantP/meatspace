import { z } from "zod";
import { MAX_OUTPUT } from "../tasks/command";

// A scheduled command on another machine: `POST /commands` with a CommandRequest, answered by a CommandResult once it
// has ended. It runs as long as the request does, so ending the request (or the connection) stops it. The client runs
// it only where its owner allows terminals, which can run as much.

/** The longest a timer can be set for. */
const LONGEST_MS = 2 ** 31 - 1;

export const CommandRequest = z.object({
  command: z.string().min(1),
  cwd: z.string().startsWith("/"),
  timeoutMs: z.number().int().positive().max(LONGEST_MS).optional(),
});
export type CommandRequest = z.infer<typeof CommandRequest>;

export const CommandResult = z.object({
  code: z.number().int().nullable(),
  signal: z.string().max(20).optional(),
  output: z.string().max(MAX_OUTPUT),
  timedOut: z.boolean().optional(),
});

/** Every character of the output can be six in JSON, and a run can take as long as it likes. */
export const COMMAND_LIMITS = { bytes: 6 * MAX_OUTPUT + 1024, ms: LONGEST_MS };
