import { z } from "zod";
import { AbsolutePath, SpaceId } from "./spaces";

/** A shell held outside meatspace (it outlives the server), attached from the browser. */
export const Terminal = z.object({
  id: z.string(),
  /** Its name, or "" when it was given none. */
  name: z.string(),
  /** The folder the shell is in now; on another host, the folder it started in. */
  cwd: z.string(),
  /** What runs in the foreground (e.g. `bash`, `vim`), or "" (always, on another host). */
  foreground: z.string(),
  cols: z.number(),
  rows: z.number(),
  /** The space it belongs to. */
  spaceId: SpaceId,
  /** Its shell's process id on this machine, when the holder says. */
  pid: z.number().optional(),
  /** Its shell is on another machine. */
  remote: z.boolean().optional(),
});
export type Terminal = z.infer<typeof Terminal>;

/** A terminal's name, as its tab shows it: one line. */
export const TerminalName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what's refused.
  .refine((s) => !/[\x00-\x1f\x7f]/.test(s), "the name must be one line of text");

export const CreateTerminalRequest = z.object({
  spaceId: SpaceId,
  name: TerminalName.optional(),
  /** Absolute folder to start in, on the space's host; the space's folder when unset. */
  cwd: AbsolutePath.optional(),
});
export type CreateTerminalRequest = z.infer<typeof CreateTerminalRequest>;

export const RenameTerminalRequest = z.object({ name: TerminalName });

export const TerminalList = z.array(Terminal);
