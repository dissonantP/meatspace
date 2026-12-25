import { z } from "zod";

const ms = z.number().int().nonnegative();

/**
 * How long one exchange in conversation mode took. Everything but `recognize` is on the phone's clock,
 * in ms from the tap that finished speaking; a stage that wasn't reached is left out. Strict, so
 * nothing that was said can be in it.
 */
export const ExchangeTiming = z.strictObject({
  space: z.string().max(100),
  model: z.string().max(100).optional(),
  effort: z.string().max(100).optional(),
  /** The fast toggle was on: the turn ran at low effort, whatever `effort`, the session's own, says. */
  fast: z.boolean().optional(),
  /** A turn was already running or waiting, so the agent's times may be partly that one's. */
  busy: z.boolean().optional(),
  /** Seconds of speech recorded. */
  speech: z.number().nonnegative().optional(),
  /** The recording ended and decoded. */
  decoded: ms.optional(),
  /** The text back from the server: uploading it, recognizing and the reply. */
  recognized: ms.optional(),
  /**
   * The recognition left after the tap, on the server's clock; `loading` if the model wasn't loaded
   * yet. `pieces`: how many were already sent while you talked.
   */
  recognize: z.strictObject({ ms, loading: z.boolean(), pieces: z.number().int().nonnegative().optional() }).optional(),
  sent: ms.optional(),
  firstText: ms.optional(),
  turnEnd: ms.optional(),
  /** The first reply started to be read aloud. */
  reading: ms.optional(),
  /** The microphone opened again. */
  mic: ms.optional(),
  /** You had to tap to try again, so the stages after that include your wait. */
  retried: z.boolean().optional(),
  replies: ms,
  /** Permissions and questions in mid-turn; the time between is yours, not the agent's. */
  requests: z
    .array(z.strictObject({ kind: z.enum(["permission", "question"]), asked: ms, answered: ms.optional() }))
    .max(100),
  /**
   * `mic`: ran to the end. `tap`: the turn was over, but you opened the microphone yourself, so there's
   * no `mic`. Otherwise it was cut off: by your next message, by leaving the mode, or dropped before
   * it was sent (discarded, or nothing heard).
   */
  end: z.enum(["mic", "tap", "next", "closed", "dropped"]),
});
export type ExchangeTiming = z.infer<typeof ExchangeTiming>;
