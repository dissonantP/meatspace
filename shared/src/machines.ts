import { z } from "zod";
import { HostId } from "./agents";

/** Codex on a machine: the name of its Ask permission profile, and the skills its sessions can be given. */
export const CodexInfo = z.object({
  askProfile: z.string().regex(/^meatspace_ask_[0-9a-f]{16}$/),
  skills: z.array(z.object({ name: z.string().max(200), description: z.string().max(500) })).max(500),
});
export type CodexInfo = z.infer<typeof CodexInfo>;

/**
 * The loosest permission mode a machine allows, by Meatspace's names for them: Ask, Accept edits, Auto or Bypass. Below
 * Bypass an approval counts for one time only.
 */
export const LoosestMode = z.enum(["default", "acceptEdits", "auto", "bypassPermissions"]);
export type LoosestMode = z.infer<typeof LoosestMode>;

/**
 * What a machine's client says of it when the server asks, whatever its version: claims, shown to the user, never
 * relied on. Fields may be added, and none changed or relied on to be there.
 */
export const ClientStatus = z.object({
  platform: z.string().max(100),
  /** Which release of the client it runs (server/src/client/release.ts). */
  release: z.number().int().optional(),
  /** The folders spaces there may use, set on that machine. */
  folders: z.array(z.string().max(4096)).max(100),
  /** Whether that machine allows terminals. */
  terminals: z.boolean(),
  loosestMode: LoosestMode.optional(),
  /** Whether it updates itself while no agent runs there. */
  autoUpdate: z.boolean().optional(),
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
  /** Its client is too old for this server (or too new): it only says how it is, and isn't used until it's updated. */
  needsUpdate: z.boolean().optional(),
  /** This server has another release of the client than the machine runs. */
  updateAvailable: z.boolean().optional(),
  pairedAt: z.string().optional(),
  lastSeen: z.string().optional(),
  ...ClientStatus.omit({ release: true }).partial().shape,
});
export type MachineInfo = z.infer<typeof MachineInfo>;

/** A one-time code that pairs a client as the machine it was made for. */
export const PairingCode = z.object({ code: z.string(), expiresAt: z.string() });
export type PairingCode = z.infer<typeof PairingCode>;
