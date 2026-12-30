import { z } from "zod";
import { HostId } from "./agents";
import { SharedState } from "./shared-instructions";

/** The client's own command, as typed on the machine: it may not be on the PATH there. */
export const CLIENT_COMMAND = "~/.local/bin/meatspace-client";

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
  /** Whether that machine takes the shared instructions, skills, roles and output styles, and its own. */
  sharedInstructions: z.boolean().optional(),
  /** Whether it takes shared hooks and workflows too, which run code. */
  sharedCode: z.boolean().optional(),
  /** Whether that machine lets Meatspace set which Claude account it's on. */
  claudeAccounts: z.boolean().optional(),
  /** Whether Claude there uses a login Meatspace lent it. */
  borrowsClaude: z.boolean().optional(),
  /** Set if the account there runs a Meatspace of its own: whether the client can reach it, to link the two. */
  meatspace: z.enum(["reachable", "unreachable"]).optional(),
  /** Whether the agents there go on while Meatspace is replaced. */
  holdsAgents: z.boolean().optional(),
  /** Whether it can do Meatspace's background work (summaries, say) with its own agent CLI. */
  writes: z.boolean().optional(),
  /** Whether it can send the files it kept its own version of, to be shown. */
  showsOwn: z.boolean().optional(),
});
export type ClientStatus = z.infer<typeof ClientStatus>;

/**
 * An update of a machine's client that the user started in Admin: it runs, it ran to its end (the client may still be on
 * its way back), or it failed, and then `said` is why, in the command's own words.
 */
export const ClientUpdate = z.object({ state: z.enum(["running", "ran", "failed"]), said: z.string().optional() });
export type ClientUpdate = z.infer<typeof ClientUpdate>;

/**
 * Another machine that runs the Meatspace client, as Admin shows it: whether it's connected now, why not if not, and
 * what the client last said of the machine.
 */
export const MachineInfo = z.object({
  name: HostId,
  connected: z.boolean(),
  /** It was let go so that it can sleep: that's not being offline. */
  asleep: z.boolean().optional(),
  /** What its sleep or wake command said when it failed, until that one works again. */
  commandFailed: z.object({ sleep: z.string().optional(), wake: z.string().optional() }).optional(),
  error: z.string().optional(),
  /**
   * What it takes for it to connect, if that's known: the client installed there, or again as it's from another version
   * of Meatspace, or its client told to forget the other Meatspace it belongs to.
   */
  needs: z.enum(["install", "update", "forget"]).optional(),
  /** Meatspace comes with another release of the client than the machine runs. */
  updateAvailable: z.boolean().optional(),
  lastSeen: z.string().optional(),
  ...ClientStatus.omit({ release: true }).partial().shape,
  /** How sharing with it went, once something was sent. */
  shared: SharedState.optional(),
  update: ClientUpdate.optional(),
  /** How many of its agents are in a turn or have background work now. */
  working: z.number().int().optional(),
});
export type MachineInfo = z.infer<typeof MachineInfo>;

/** The machines with the client, and the script that installs it: a file on Meatspace's own machine. */
export const MachineList = z.object({ machines: z.array(MachineInfo), installer: z.string() });
export type MachineList = z.infer<typeof MachineList>;
