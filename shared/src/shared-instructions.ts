import { z } from "zod";

/**
 * The instructions, skills, roles, output styles, workflows and hooks every machine with the client has a copy of,
 * and each machine's own instructions. All are files, of a type. Meatspace sends them; the client there, which doesn't trust it, decides what it writes into its Claude folder.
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

/** A part of a path that's there to be seen, and can't be taken for another. */
const openSegment = (s: string) =>
  s !== "" && !s.startsWith(".") && !/[\\\0]/.test(s) && s.search(IGNORED_IN_NAMES) < 0 && s !== "node_modules";

const goodSegment = (s: string) => openSegment(s) && !SECRET_NAME.test(s);

/** Whether a name on the path may be a secret's. */
export const secretNamed = (path: string) => path.split("/").some((part) => SECRET_NAME.test(part));

/**
 * A file or folder a program writes for itself (Python's compiled files, an editor's backup, a file manager's notes):
 * each machine makes its own, so it's not shared, compared or said to be left out.
 */
export const generated = (path: string) =>
  path.split("/").some((part) => /^__pycache__$|\.py[co]$|~$|^Thumbs\.db$|^desktop\.ini$/i.test(part));

/** What's shared, by type, in the order it's listed. One that `runsCode` is reviewed unless the user says otherwise,
 * and a machine takes it only if its owner said so for code too. `since` is the client release that first took it,
 * for one that didn't from the start. */
export const SHARED_TYPES = [
  { id: "instructions", label: "Instructions", runsCode: false },
  { id: "skills", label: "Skills", runsCode: false },
  { id: "roles", label: "Roles", runsCode: false },
  { id: "styles", label: "Output styles", runsCode: false, since: 16 },
  { id: "workflows", label: "Workflows", runsCode: true, since: 17 },
  { id: "hooks", label: "Hooks", runsCode: true, since: 17 },
] as const;
export type SharedType = (typeof SHARED_TYPES)[number]["id"];
export const SharedTypeId = z.enum(SHARED_TYPES.map((t) => t.id));

export const runsCode = (type: SharedType) => SHARED_TYPES.some((t) => t.id === type && t.runsCode);

/** A shared hook is a Claude Code plugin in the skills folder; these two files make a folder one. */
export const HOOK_MANIFEST = ".claude-plugin/plugin.json";
export const HOOK_CONFIG = "hooks/hooks.json";
const SCRIPTS = "scripts/";

const skillFolder = (path: string) => /^skills\/[^/]+(?=\/)/.exec(path)?.[0];

/** The folders among `paths` that are hooks. */
export function hookFolders(paths: Iterable<string>): Set<string> {
  const all = new Set(paths);
  const found = new Set<string>();
  for (const path of all) {
    const folder = skillFolder(path);
    if (folder && path === `${folder}/${HOOK_MANIFEST}` && all.has(`${folder}/${HOOK_CONFIG}`)) found.add(folder);
  }
  return found;
}

/** Why a path with a part like that isn't shared. */
export const HIDDEN_NAME = "its name is hidden, or isn't a plain one";
/** The one reason the user can override, file by file; see `notShared`. */
export const SECRET_NAMED = "its name suggests it holds a secret";

/** The first client release that takes a secret-named file the user had copied anyway. */
export const SECRET_NAMED_SINCE = 25;

/** Whether no part of the path is hidden or may hold a secret. */
export const plainPath = (path: string) => path.split("/").every(goodSegment);

/** The item a shared file belongs to; `hooks` are the folders that are hooks. */
export function itemOf(path: string, hooks: ReadonlySet<string>): { id: string; type: SharedType; name: string } {
  const item = (type: SharedType, name: string) => ({ id: `${type}:${name}`, type, name });
  const [top, second = ""] = path.split("/");
  if (top === "skills") return item(hooks.has(`skills/${second}`) ? "hooks" : "skills", second);
  if (top === "agents") return item("roles", second.slice(0, -".md".length));
  if (top === "output-styles") return item("styles", second.slice(0, -".md".length));
  if (top === "workflows") return item("workflows", second.slice(0, -".js".length));
  return item("instructions", path);
}

/**
 * Why the file at `path` in the Claude folder isn't one that's shared; nothing if it is. With `anyway`, a name that may
 * be a secret's is no reason: only for a file the user had copied anyway. Every other reason comes first, and stays.
 */
export function notShared(path: string, hooks: ReadonlySet<string> = new Set(), anyway = false): string | undefined {
  return otherwiseNotShared(path, hooks) ?? (!anyway && secretNamed(path) ? SECRET_NAMED : undefined);
}

/** `notShared`, but for names that may be a secret's. */
function otherwiseNotShared(path: string, hooks: ReadonlySet<string>): string | undefined {
  if (path === "CLAUDE.md") return undefined;
  if (path.length > SHARED_LIMITS.path) return "its path is too long";
  const parts = path.split("/");
  if (parts.length > SHARED_LIMITS.depth) return "it's too deep";
  const folder = skillFolder(path);
  if (folder && hooks.has(folder)) {
    const inside = path.slice(folder.length + 1);
    if (inside !== HOOK_MANIFEST && inside !== HOOK_CONFIG && !inside.startsWith(SCRIPTS))
      return "of a hook's folder only its manifest, hooks.json and scripts are shared";
    if (!parts.every((part) => part === ".claude-plugin" || openSegment(part))) return HIDDEN_NAME;
    return undefined;
  }
  if (!parts.every(openSegment)) return HIDDEN_NAME;
  const [top, ...rest] = parts.map((p) => p.toLowerCase());
  const name = rest.at(-1) ?? "";
  if (["settings.json", "settings.local.json", "hooks.json", "monitors.json"].includes(name))
    return "it can make things run by themselves";
  if (path === MACHINE_RULE) return "it's a machine's own";
  if (parts[0] !== top) return "it isn't a shared file";
  if (top === "rules" && rest.length && name.endsWith(".md")) return undefined;
  if ((top === "agents" || top === "output-styles") && rest.length === 1 && name.endsWith(".md")) return undefined;
  if (top === "workflows" && rest.length === 1 && name.endsWith(".js")) return undefined;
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
  /**
   * The files whose name may be a secret's that the user had copied anyway, by path: a client takes no other such file. Only
   * in a set that has one, as a client older than `SECRET_NAMED_SINCE` refuses a set with it.
   */
  secretNamed: z.array(z.string().max(SHARED_LIMITS.path)).max(SHARED_LIMITS.files).optional(),
  /** Files and folders that are there but weren't sent: what the machine has of them stays. */
  held: z
    .array(z.string().max(SHARED_LIMITS.path + 100))
    .max(SHARED_LIMITS.files * 2)
    .optional(),
});
export type SharedSet = z.infer<typeof SharedSet>;

const path = z.string().max(SHARED_LIMITS.path + 100);

/** The keys of a hook's handler that are passed on; others are dropped. */
const HANDLER_KEYS = [
  "type",
  "command",
  "args",
  "timeout",
  "if",
  "async",
  "statusMessage",
  "shell",
  "onFailure",
  "once",
];

const Handler = z.looseObject({
  type: z.literal("command"),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
});
const HookConfig = z.looseObject({
  hooks: z.record(
    z.string().regex(/^[A-Za-z]+$/),
    z.array(z.looseObject({ matcher: z.string().optional(), hooks: z.array(Handler) })),
  ),
});

/** What would have a command run a file that isn't part of the hook, such as a shared skill's script. */
const OUTSIDE = /\.claude\b|CLAUDE_CONFIG_DIR|(^|[/=\s:])\.\.($|[/\s;|&)])/;

export type HookHandler = { event: string; command: string; args?: string[] | undefined };

/**
 * A hook's `hooks.json` as it's written on another machine, with only what's known of it, and its handlers; or why it
 * can't be shared.
 */
export function hookConfig(text: string): { text: string; handlers: HookHandler[] } | { why: string } {
  let parsed: z.infer<typeof HookConfig>;
  try {
    parsed = HookConfig.parse(JSON.parse(text));
  } catch {
    return { why: "its hooks.json can't be read, or has hooks that aren't commands" };
  }
  const handlers: HookHandler[] = [];
  const hooks = Object.entries(parsed.hooks).map(([event, groups]) => [
    event,
    groups.map(({ matcher, hooks }) => ({
      ...(matcher !== undefined && { matcher }),
      hooks: hooks.map((handler) => {
        handlers.push({ event, command: handler.command, args: handler.args });
        return Object.fromEntries(Object.entries(handler).filter(([key]) => HANDLER_KEYS.includes(key)));
      }),
    })),
  ]);
  // As the shell reads it, so that quotes within a name don't hide it.
  const words = handlers.map((h) => [h.command, ...(h.args ?? [])].join(" ").replace(/["'\\]/g, ""));
  if (words.some((w) => OUTSIDE.test(w)))
    return {
      why: "a command names the Claude folder or goes up with ..: use ${CLAUDE_PLUGIN_ROOT} for the hook's own files",
    };
  return { text: `${JSON.stringify({ hooks: Object.fromEntries(hooks) }, null, 2)}\n`, handlers };
}

/** How a hook is on a machine: `broken` says why it can't run; `tested` that a test of its own was run. */
export const HookCheck = z.object({
  name: z.string().max(SHARED_LIMITS.path),
  broken: z.string().max(500).optional(),
  tested: z.boolean().optional(),
});
export type HookCheck = z.infer<typeof HookCheck>;

/** What a machine did with the set. */
export const SharedResult = z.object({
  /** Files that are the machine's own and differ, so they stay; `take` if Meatspace may have them replaced. */
  kept: z.array(z.object({ path, take: z.boolean() })).max(SHARED_LIMITS.files * 2),
  /** Files it won't have, and why. */
  left: z.array(z.object({ path, why: z.string().max(300) })).max(SHARED_LIMITS.files * 2),
  hooks: z.array(HookCheck).max(SHARED_LIMITS.files).optional(),
});
export type SharedResult = z.infer<typeof SharedResult>;

/** How sharing with a machine went, as Admin shows it: `at` is when it last answered. */
export const SharedState = z.object({
  ...SharedResult.partial().shape,
  at: z.string().optional(),
  error: z.string().optional(),
});
export type SharedState = z.infer<typeof SharedState>;

/** Files a machine kept its own version of, asked for by path so the user can see how they differ. */
export const OwnFilesRequest = z.strictObject({ paths: z.array(path).max(SHARED_LIMITS.files * 2) });
export type OwnFilesRequest = z.infer<typeof OwnFilesRequest>;

/** What the machine says of them: one without `data` is too big to be sent. `modified`: when it last changed there. */
export const OwnFiles = z.object({
  files: z
    .array(
      z.object({
        path,
        data: z
          .string()
          .max(2 * SHARED_LIMITS.file)
          .optional(),
        modified: z.iso.datetime().optional(),
      }),
    )
    .max(SHARED_LIMITS.files * 2),
});
export type OwnFiles = z.infer<typeof OwnFiles>;

/** Which of a machine's own files to look at: these paths, or an item's: /api/sharing/differences. */
export const DifferencesRequest = z.strictObject({
  machine: z.string(),
  of: z.union([
    z.strictObject({ paths: z.array(z.string()).max(SHARED_LIMITS.files * 2) }),
    z.strictObject({ item: z.string() }),
  ]),
});
export type DifferencesRequest = z.infer<typeof DifferencesRequest>;

/** A machine's own files against the shared ones. A side that can't be shown as text isn't given, and `why` says so. */
export const Differences = z.object({
  files: z.array(
    z.object({
      path: z.string(),
      own: z.string().optional(),
      shared: z.string().optional(),
      ownModified: z.string().optional(),
      sharedModified: z.string().optional(),
      why: z.string().optional(),
    }),
  ),
});
export type Differences = z.infer<typeof Differences>;

/** An agent's reading of them, in plain text. */
export const DifferencesReview = z.object({ text: z.string() });

export const TakeSharedRequest = z.strictObject({ paths: z.array(z.string()).min(1).max(SHARED_LIMITS.files) });

/** Why an item waits to be reviewed. */
const Waiting = z.enum(["new", "changed", "removed"]);

export const SharedItem = z.object({
  id: z.string(),
  type: SharedTypeId,
  name: z.string(),
  /** Set while it waits for the user's approval; the machines have what was approved before. */
  waiting: Waiting.optional(),
  /** The machines it's unticked for. */
  off: z.array(z.string()),
  /** The machines the user has keep their own version of it: it isn't sent there, and what they have stays. */
  own: z.array(z.string()),
  /** Changes with what's in it, on one that waits. */
  hash: z.string().optional(),
});
export type SharedItem = z.infer<typeof SharedItem>;

/** A hook in Meatspace's own settings.json, which isn't shared until it's moved; `why` says why it can't be. */
export const SettingsHook = z.object({
  id: z.string(),
  command: z.string(),
  /** A name to offer for it; may be empty. */
  name: z.string(),
  events: z.array(z.string()),
  why: z.string().optional(),
});
export type SettingsHook = z.infer<typeof SettingsHook>;

export const MoveHookRequest = z.strictObject({
  id: z.string(),
  name: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "letters, digits and dashes")
    .max(64),
});

/** Everything that's shared, what waits, and the other machines: /api/sharing. */
export const Sharing = z.object({
  reviewed: z.partialRecord(SharedTypeId, z.boolean()),
  items: z.array(SharedItem),
  machines: z.array(
    z.object({
      name: z.string(),
      connected: z.boolean(),
      sharedInstructions: z.boolean().optional(),
      sharedCode: z.boolean().optional(),
      showsOwn: z.boolean().optional(),
      state: SharedState.optional(),
    }),
  ),
  /**
   * Files here that aren't shared, and why. `sendable`: held for its name only, so the user can have it copied anyway;
   * `changed`: it was, and isn't as it was then.
   */
  left: z.array(
    z.object({ path: z.string(), why: z.string(), sendable: z.boolean().optional(), changed: z.boolean().optional() }),
  ),
  /** The files that are shared although their name may be a secret's, as the user had it. */
  sentAnyway: z.array(z.string()),
  settingsHooks: z.array(SettingsHook),
});
export type Sharing = z.infer<typeof Sharing>;

/**
 * One item's files as they are and as they were approved, for the review; a side that isn't there isn't given.
 * `hash` is of what's there now, which an approval names; `events` are a hook's.
 */
export const SharedItemContent = z.object({
  id: z.string(),
  hash: z.string(),
  files: z.array(
    z.object({
      path: z.string(),
      now: z.string().optional(),
      approved: z.string().optional(),
      /** Whether it's run as a program, now. */
      executable: z.boolean().optional(),
    }),
  ),
  events: z.array(z.string()).optional(),
  /** Why the machines wouldn't take it as it is. */
  why: z.string().optional(),
});
export type SharedItemContent = z.infer<typeof SharedItemContent>;

/**
 * A held-back file, for the user to look at before sending it anyway: /api/sharing/held. `hash` is of what's there,
 * which sending names; no `text` for what isn't text.
 */
export const HeldFile = z.object({ path: z.string(), hash: z.string(), text: z.string().optional() });
export type HeldFile = z.infer<typeof HeldFile>;

/**
 * Where a held-back file would go: the machines that get it, those that do once their client is updated, and whether
 * it first waits for the user's OK. /api/sharing/held/to, which gives nothing of what's in it.
 */
export const HeldTo = z.object({ to: z.array(z.string()), outdated: z.array(z.string()), waits: z.boolean() });
export type HeldTo = z.infer<typeof HeldTo>;

export const SendHeldRequest = z.strictObject({ path: z.string(), hash: z.string() });
export const HoldBackRequest = z.strictObject({ path: z.string() });

export const ApproveSharedRequest = z.strictObject({ id: z.string(), hash: z.string() });
export const TickSharedRequest = z.strictObject({ id: z.string(), machine: z.string(), on: z.boolean() });
export const ReviewSharedRequest = z.strictObject({ type: SharedTypeId, on: z.boolean() });
