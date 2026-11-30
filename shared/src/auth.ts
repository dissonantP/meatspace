import { z } from "zod";

/** Normal password rules, per NIST SP 800-63B: at least 8 characters (code points), nothing else. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_TOO_SHORT = `the password needs at least ${PASSWORD_MIN_LENGTH} characters`;
export const passwordLongEnough = (password: string) => [...password].length >= PASSWORD_MIN_LENGTH;
/** A password being set; logging in takes any, so an older shorter one still works. */
const NewPasswordText = z.string().refine(passwordLongEnough, PASSWORD_TOO_SHORT);

export const LoginRequest = z.object({ password: z.string() });
export type LoginRequest = z.infer<typeof LoginRequest>;

/** Admin › Account's change password: the current one, then the new one. */
export const ChangePasswordRequest = z.object({ current: z.string(), password: NewPasswordText });
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

/**
 * Whether first run is still going (no password yet, or its Start not pressed), and whether its
 * password is set; anyone can ask, before logging in.
 */
export const SetupStatus = z.object({ firstRun: z.boolean(), passwordSet: z.boolean() });
export type SetupStatus = z.infer<typeof SetupStatus>;

/** First run's password, with the one-time token from the setup link the server printed. */
export const SetupPasswordRequest = z.object({ token: z.string(), password: NewPasswordText });
export type SetupPasswordRequest = z.infer<typeof SetupPasswordRequest>;
