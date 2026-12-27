import { AbsolutePath, type AgentCliId, AgentCliStatus, SpaceId, TerminalName } from "@meatspace/shared";
import { z } from "zod";

// The client's requests for terminals. It holds them, so they go on when the connection drops and end when the client
// does. All are refused while terminals are turned off on the machine, whose own setting that is.
//
//   POST   /terminals                starts one (MachineTerminalRequest)
//   GET    /terminals                all of them
//   PATCH  /terminals/<id>           renames or resizes it (MachineTerminalChange)
//   DELETE /terminals/<id>           ends it
//   POST   /terminals/<id>/io        body: what's typed; answer: what's on its screen, and then all it prints. The
//                                    answer ends when the terminal does

export const MachineTerminalRequest = z.object({
  spaceId: SpaceId,
  name: TerminalName.optional(),
  /** What runs in it: a shell in a folder, an agent CLI's own login, or one that adds an account. */
  run: z.union([
    z.strictObject({ shell: AbsolutePath }),
    z.strictObject({ login: AgentCliStatus.shape.id as z.ZodType<AgentCliId> }),
    /** Claude's login in a folder of its own, to save one more account. */
    z.strictObject({ addAccount: z.literal(true) }),
  ]),
});
export type MachineTerminalRequest = z.infer<typeof MachineTerminalRequest>;

const Side = z.number().int().min(1).max(1000);
export const MachineTerminal = z.object({
  id: z.uuid(),
  spaceId: SpaceId,
  /** "" when it was given none. */
  name: TerminalName.or(z.literal("")),
  /** The folder it started in. */
  cwd: z.string().max(4096),
  cols: Side,
  rows: Side,
});
export type MachineTerminal = z.infer<typeof MachineTerminal>;

export const MachineTerminalChange = z.union([
  z.strictObject({ name: TerminalName }),
  z.strictObject({ cols: Side, rows: Side }),
]);
export type MachineTerminalChange = z.infer<typeof MachineTerminalChange>;
