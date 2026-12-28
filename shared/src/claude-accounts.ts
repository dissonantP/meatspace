import { z } from "zod";
import { HostId } from "./agents";

/** Why a machine whose owner hasn't turned switching on lists no accounts. */
export const ACCOUNTS_OFF = "Off on this machine";

/** The name of the terminal in which one more account is logged in. */
export const ADD_ACCOUNT_TERMINAL = "Add Claude account";

export const AccountId = z.string().regex(/^[0-9a-f]{32}$/);

/** A Claude login saved on a machine, as the user is told of it: never its tokens. */
export const ClaudeAccount = z.object({
  id: AccountId,
  email: z.string(),
  organization: z.string().optional(),
  /** The subscription, e.g. "max". */
  plan: z.string().optional(),
  /** The one Claude Code is logged in with there. */
  live: z.boolean(),
  /** When the sign-in ends and the login has to be done again, if Claude says. */
  signInEnds: z.iso.datetime().optional(),
});
export type ClaudeAccount = z.infer<typeof ClaudeAccount>;

export const ClaudeAccountList = z.object({
  /** Why accounts can't be switched there, if they can't. */
  unsupported: z.string().optional(),
  accounts: z.array(ClaudeAccount),
  /** The live account was just logged in again. */
  renewed: z.boolean().optional(),
});
export type ClaudeAccountList = z.infer<typeof ClaudeAccountList>;

/** Why another machine isn't on the account Meatspace's own is on. The last five are its client's own words for it. */
export const NotShared = z.enum([
  "offline",
  "asleep",
  "no-client",
  "update",
  "off",
  "unsupported",
  /** Its own login can't be saved, so it isn't replaced. */
  "unsaved",
  "api-key",
  "busy",
  "failed",
]);
export type NotShared = z.infer<typeof NotShared>;

/** Another machine, and whether it's on the account Meatspace's own is on. */
export const MachineAccount = z.object({
  name: HostId,
  /** The user keeps it on an account of its own. */
  own: z.boolean(),
  /** It's on the shared account, as it last said. */
  shared: z.boolean(),
  /** Why it isn't as it's meant to be, once that's known. */
  why: NotShared.optional(),
});
export type MachineAccount = z.infer<typeof MachineAccount>;

export const MachineAccounts = z.object({
  machines: z.array(MachineAccount),
  /**
   * Why Meatspace's own login can't be given to them, if it can't: it's on macOS, there's none, it ran out, or it can do
   * more than a user's.
   */
  notGiven: z.enum(["unsupported", "logged-out", "ran-out", "organization"]).optional(),
});
export type MachineAccounts = z.infer<typeof MachineAccounts>;

export const KeepAccountRequest = z.object({ own: z.boolean() });
export type KeepAccountRequest = z.infer<typeof KeepAccountRequest>;
