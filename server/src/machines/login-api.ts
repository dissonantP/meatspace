import { z } from "zod";

// `PUT /claude-login` gives a machine's client the login Meatspace's own machine has, for as long as that lasts, and
// `DELETE /claude-login` has it go back to its own.

const text = z.string().min(1).max(500);

/**
 * A login as another machine gets it: every field of it by name, so that what renews it (`refreshToken`) is neither
 * sent nor taken. Only one that acts for its user, not one that can act for an organisation (`org:...`).
 */
export const LentLogin = z.object({
  tokens: z.object({
    accessToken: z.string().regex(/^[!-~]{1,10000}$/),
    expiresAt: z.number(),
    scopes: z.array(z.string().max(200).startsWith("user:")).max(100),
    subscriptionType: text,
    rateLimitTier: text.nullish(),
  }),
  account: z.object({
    accountUuid: text,
    organizationUuid: text,
    emailAddress: text,
    organizationName: text.nullish(),
  }),
});
export type LentLogin = z.infer<typeof LentLogin>;

/**
 * What came of it, as one of these words and never as text, which could have the login in it. On the shared account:
 * another than before, the same with a newer login, or as it was. On its own: again, or as it was. Else why not.
 */
export const LoginAnswer = z.object({
  did: z.enum([
    "switched",
    "renewed",
    "same",
    "gave-back",
    "own",
    "off",
    "unsupported",
    "unsaved",
    "api-key",
    "busy",
    "failed",
  ]),
});
export type LoginAnswer = z.infer<typeof LoginAnswer>;
