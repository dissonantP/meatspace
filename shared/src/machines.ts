import { z } from "zod";
import { HostId } from "./agents";

/** Codex on a machine: the name of its Ask permission profile, and the skills its sessions can be given. */
export const CodexInfo = z.object({
  askProfile: z.string().regex(/^meatspace_ask_[0-9a-f]{16}$/),
  skills: z.array(z.object({ name: z.string().max(200), description: z.string().max(500) })).max(500),
});
export type CodexInfo = z.infer<typeof CodexInfo>;

/** What a machine's client says of it when the server asks: claims, shown to the user, never relied on. */
export const ClientStatus = z.object({
  platform: z.string().max(100),
  /** The folders spaces there may use, set on that machine. */
  folders: z.array(z.string().max(4096)).max(100),
  /** Whether that machine allows terminals. */
  terminals: z.boolean(),
  codex: CodexInfo.optional(),
});
export type ClientStatus = z.infer<typeof ClientStatus>;

/**
 * Another machine that runs the Meatspace client, as Admin shows it: whether its client is connected now, and what the
 * client last said of the machine. One whose client was removed stays while spaces are on it, with `paired` false.
 */
export const MachineInfo = z.object({
  name: HostId,
  paired: z.boolean(),
  connected: z.boolean(),
  /** Its client speaks another version of the connection than this server, so it isn't used until it's updated. */
  needsUpdate: z.boolean().optional(),
  pairedAt: z.string().optional(),
  lastSeen: z.string().optional(),
  ...ClientStatus.omit({ codex: true }).partial().shape,
});
export type MachineInfo = z.infer<typeof MachineInfo>;

/** A one-time code that pairs a client as the machine it was made for. */
export const PairingCode = z.object({ code: z.string(), expiresAt: z.string() });
export type PairingCode = z.infer<typeof PairingCode>;
