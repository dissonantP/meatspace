import { z } from "zod";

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
