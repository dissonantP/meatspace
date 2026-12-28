import { z } from "zod";

/**
 * The instructions, skills, roles and output styles every machine with the client has a copy of, and each machine's own instructions.
 * Meatspace sends them; the client there, which doesn't trust it, decides what it writes into its Claude folder.
 */

/** A machine's own instructions, in its Claude folder. Never one of the shared files. */
export const MACHINE_RULE = "rules/meatspace-machine.md";

/** Says what the machine's own file is, at its top, for whoever reads it. */
export const MACHINE_HEADING =
  "These are instructions of this machine's own. Where they disagree with others, these win.";

/** What's sent at most, in one go. */
export const SHARED_LIMITS = { files: 1000, file: 1024 * 1024, total: 6 * 1024 * 1024, path: 240, depth: 8 };

/**
 * Names that may hold secrets, never shown, written or sent even inside a skill: env files, keys, certificates,
 * credentials and tokens. Hidden names (`.env`, `.credentials.json`) are refused anyway.
 */
export const SECRET_NAME =
  /^\.env|(^|[._-])(env|secrets?|credentials?|tokens?|keys?|passwords?)([._-]|$)|\.(pem|key|p12|pfx|jks|keystore)$|^id_(rsa|dsa|ecdsa|ed25519)/i;

/** Characters that don't show and some file systems ignore, so a name with them can be another one. */
export const IGNORED_IN_NAMES = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;

const goodSegment = (s: string) =>
  s !== "" &&
  !s.startsWith(".") &&
  !/[\\\0]/.test(s) &&
  s.search(IGNORED_IN_NAMES) < 0 &&
  !SECRET_NAME.test(s) &&
  s !== "node_modules";

/** Why the file at `path` in the Claude folder isn't one that's shared; nothing if it is. */
export function notShared(path: string): string | undefined {
  if (path === "CLAUDE.md") return undefined;
  if (path.length > SHARED_LIMITS.path) return "its path is too long";
  const parts = path.split("/");
  if (parts.length > SHARED_LIMITS.depth) return "it's too deep";
  if (!parts.every(goodSegment)) return "its name is hidden, or may be a secret's";
  const [top, ...rest] = parts.map((p) => p.toLowerCase());
  const name = rest.at(-1) ?? "";
  if (name === "settings.json" || name === "settings.local.json" || name === "hooks.json")
    return "it can make things run by themselves";
  if (path === MACHINE_RULE) return "it's a machine's own";
  if (parts[0] !== top) return "it isn't a shared file";
  if (top === "rules" && rest.length && name.endsWith(".md")) return undefined;
  if ((top === "agents" || top === "output-styles") && rest.length === 1 && name.endsWith(".md")) return undefined;
  if (top === "skills" && rest.length > 1 && rest[0] !== "synced") {
    // What Codex reads there can have it connect to servers.
    if (rest.slice(1).includes("agents") || /\.ya?ml$/.test(name)) return "Codex would act on it";
    return undefined;
  }
  return "it isn't a shared file";
}

export const SharedFile = z.strictObject({
  path: z.string().max(SHARED_LIMITS.path),
  /** Base64. */
  data: z.string().max(2 * SHARED_LIMITS.file),
  executable: z.boolean().optional(),
});
export type SharedFile = z.infer<typeof SharedFile>;

/** Everything a machine is to have. A file of an earlier one that isn't here any more is removed there. */
export const SharedSet = z.strictObject({
  files: z.array(SharedFile).max(SHARED_LIMITS.files),
  /** This machine's own instructions; empty if it has none. */
  machine: z.string().max(SHARED_LIMITS.file),
  /** Files the machine kept its own version of, to be replaced all the same, as far as the client lets the server. */
  take: z.array(z.string().max(SHARED_LIMITS.path)).max(SHARED_LIMITS.files).optional(),
  /** Files and folders that are there but weren't sent: what the machine has of them stays. */
  held: z
    .array(z.string().max(SHARED_LIMITS.path + 100))
    .max(SHARED_LIMITS.files * 2)
    .optional(),
});
export type SharedSet = z.infer<typeof SharedSet>;

const path = z.string().max(SHARED_LIMITS.path + 100);

/** What a machine did with the set. */
export const SharedResult = z.object({
  /** Files that are the machine's own and differ, so they stay; `take` if Meatspace may have them replaced. */
  kept: z.array(z.object({ path, take: z.boolean() })).max(SHARED_LIMITS.files * 2),
  /** Files it won't have, and why. */
  left: z.array(z.object({ path, why: z.string().max(300) })).max(SHARED_LIMITS.files * 2),
});
export type SharedResult = z.infer<typeof SharedResult>;

/** How sharing with a machine went, as Admin shows it. */
export const SharedState = z.object({
  ...SharedResult.partial().shape,
  error: z.string().optional(),
});
export type SharedState = z.infer<typeof SharedState>;

export const TakeSharedRequest = z.strictObject({ paths: z.array(z.string()).min(1).max(SHARED_LIMITS.files) });
