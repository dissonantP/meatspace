import { z } from "zod";

/** What a program is to Meatspace: a space's agent, a space's terminal, the server itself, or anything else. */
export const ProgramKind = z.enum(["agent", "terminal", "server", "other"]);
export type ProgramKind = z.infer<typeof ProgramKind>;

/**
 * One program and everything it started, with how many processes that is, their CPU (percent of
 * the whole machine, like the total) and memory (resident, in bytes). Other programs are grouped by name.
 */
export const Program = z.object({
  id: z.string(),
  kind: ProgramKind,
  name: z.string(),
  /** The space whose agent or terminal it is. */
  spaceId: z.string().optional(),
  processes: z.number(),
  cpu: z.number(),
  memory: z.number(),
});
export type Program = z.infer<typeof Program>;

/** A machine: CPU use (percent of all cores) and memory, with its programs when asked for. */
export const SystemLoad = z.object({
  cpu: z.number(),
  cores: z.number(),
  memory: z.object({ used: z.number(), total: z.number() }),
  programs: z.array(Program).optional(),
});
export type SystemLoad = z.infer<typeof SystemLoad>;

/**
 * Why another machine's load can't be shown: it has no Meatspace client, can't be reached, runs a client too old to
 * say, or didn't give an answer that can be used.
 */
export const Unavailable = z.enum(["no-client", "offline", "asleep", "old-client", "failed"]);
export type Unavailable = z.infer<typeof Unavailable>;

/** What GET /api/system answers: the machine's load, or why there's none. */
export type SystemReading = SystemLoad | { unavailable: Unavailable };
