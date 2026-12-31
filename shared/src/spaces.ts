import { z } from "zod";
import { HttpsOrigin } from "./origin";
import { CronSchedule } from "./schedule";

/** Home's id. Home is the root space: it always exists and can't be moved or deleted. */
export const HOME_SPACE_ID = "home";

export const SpaceId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "ids are 1 to 64 letters, digits, dashes or underscores");

export const SpaceName = z.string().trim().min(1, "a name is required").max(200);
/**
 * A name given to a space now: none of what a wiki link to its docs gives meaning to, since links
 * name the space by its path from Home (`[[Parent/Space:doc]]`; see wiki.ts). Spaces named before
 * keep their names.
 */
export const NewSpaceName = SpaceName.regex(
  /^[^/\\|#@^[\]]+$/,
  "space names can't have backslashes or any of / | # @ ^ [ ]",
);

/**
 * How a space hears about what its subspaces did: in a briefing with your next message, on a
 * schedule, once enough turns have ended in them, or never.
 */
export const HearAboutSubspaces = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("with-next-message") }),
  z.object({ mode: z.literal("schedule"), schedule: CronSchedule }),
  z.object({ mode: z.literal("after-turns"), turns: z.number().int().positive() }),
  z.object({ mode: z.literal("never") }),
]);
export type HearAboutSubspaces = z.infer<typeof HearAboutSubspaces>;

export const AbsolutePath = z.string().startsWith("/", "the folder must be an absolute path");

/** A folder in a space's folder, as its path from there: names joined by slashes, e.g. `site` or `docs/site`. */
export const InnerFolder = z
  .string()
  .refine(
    (path) => path.split("/").every((p) => p !== "" && p !== "." && p !== ".." && !/[\\\0]/.test(p)),
    "the folder must be a path in the space's folder, like site or docs/site",
  );

/**
 * Where a space's working folder is. Auto (the default, also when unset): Meatspace makes a flat
 * folder under the spaces root the first time one is needed, and `path` is set from then on; it
 * never moves. Existing: any folder allowed on the space's host, e.g. a repo. New git repo and New
 * worktree: a flat folder under the spaces root too, made when the space is, with `git init` run in
 * it, or as a worktree of `repo` on a new `branch` cut from the repo's main branch.
 */
export const SpaceFolder = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("auto"), path: AbsolutePath.optional() }),
  z.object({ kind: z.literal("existing"), path: AbsolutePath }),
  z.object({ kind: z.literal("new-repo"), path: AbsolutePath }),
  z.object({ kind: z.literal("new-worktree"), path: AbsolutePath, repo: AbsolutePath, branch: z.string().min(1) }),
]);
export type SpaceFolder = z.infer<typeof SpaceFolder>;

const AutoFolderChoice = z.strictObject({ kind: z.literal("auto") });
const ExistingFolderChoice = z.object({ kind: z.literal("existing"), path: AbsolutePath });

/** The folder setting as it's chosen: the paths of folders Meatspace makes are Meatspace's to set. */
export const SpaceFolderChoice = z.discriminatedUnion("kind", [
  AutoFolderChoice,
  ExistingFolderChoice,
  z.strictObject({ kind: z.literal("new-repo") }),
  /** `repo` is the repo's top folder, on the space's host. */
  z.strictObject({ kind: z.literal("new-worktree"), repo: AbsolutePath }),
]);
export type SpaceFolderChoice = z.infer<typeof SpaceFolderChoice>;

/** The named colors a space can be marked with; each is a scheme token `--sc-<name>`. */
export const SPACE_COLORS = ["red", "amber", "green", "cyan", "blue", "violet", "pink", "slate"] as const;
export const NamedSpaceColor = z.enum(SPACE_COLORS);
export type NamedSpaceColor = z.infer<typeof NamedSpaceColor>;
/** A space's color: one of the scheme's named colors, or any color picked as `#rrggbb`. */
export const SpaceColor = z.union([NamedSpaceColor, z.string().regex(/^#[0-9a-f]{6}$/i)]);
export type SpaceColor = z.infer<typeof SpaceColor>;

/** A space's own settings. Each is unset until it's chosen. */
export const SpaceSettings = z.object({
  /** The space's working folder; unset is Auto with no folder yet. */
  folder: SpaceFolder.optional(),
  /** The host its agent and folder are on. */
  host: z.string().min(1).optional(),
  /** The folders it had on the hosts it was switched away from, by host: switching back gives it that one again. */
  folders: z.record(z.string(), SpaceFolder).optional(),
  /** The role its agent starts from. */
  role: z.string().min(1).optional(),
  /** The agent CLI its agent runs, e.g. `claude`. */
  agentCli: z.string().min(1).optional(),
  permissionMode: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  /** The thinking level (effort), applied when the model offers it. */
  effort: z.string().min(1).optional(),
  hearAboutSubspaces: HearAboutSubspaces.optional(),
  /** Where the space's site is, in its folder; unset while it has no site. */
  siteFolder: InnerFolder.optional(),
  /** What the space is for, as set by the user or its agent; unset, the one written automatically counts. */
  description: z.string().trim().min(1).optional(),
  /** Context for the agent, sent on top of the first prompt that starts it, then cleared: it's for that start only. */
  preamble: z.string().trim().min(1).optional(),
  /** Its marker color; unset, it takes its parent's. */
  color: SpaceColor.optional(),
  /** Whether the space needs something from the user (input or work): a yellow mark by its name. */
  needsYou: z.boolean().optional(),
  /** Freeform labels the sidebar can filter by. */
  tags: z.array(z.string().trim().min(1)).optional(),
});
export type SpaceSettings = z.infer<typeof SpaceSettings>;

/**
 * The app's defaults for new spaces (set in Admin), copied into a space when it's created; the
 * default role is copied in too, but is RoleStore's `defaultRole` setting. There's no default
 * host: a space takes its parent's, and Home is on this machine.
 * Changing one affects new spaces only. Model may be unset: the agent CLI's own.
 */
export const SpaceDefaults = SpaceSettings.pick({
  agentCli: true,
  permissionMode: true,
  model: true,
  hearAboutSubspaces: true,
}).required({ agentCli: true, permissionMode: true, hearAboutSubspaces: true });
export type SpaceDefaults = z.infer<typeof SpaceDefaults>;

/** The spaces root: the folder Auto, New git repo and New worktree folders are made in. */
export const SpacesRootSetting = z.object({ path: AbsolutePath });
export type SpacesRootSetting = z.infer<typeof SpacesRootSetting>;

/** The extra folders agents on this machine may work in (besides the projects folder and the spaces roots). */
// Paths may start with ~; the server expands and checks them.
export const AllowedFoldersSetting = z.object({ folders: z.array(z.string().min(1, "type a folder path")) });
export type AllowedFoldersSetting = z.infer<typeof AllowedFoldersSetting>;

/** The other addresses whose pages may show Meatspace in a frame. */
export const MayEmbedSetting = z.object({ origins: z.array(HttpsOrigin).max(50), anyone: z.boolean() });
export type MayEmbedSetting = z.infer<typeof MayEmbedSetting>;

/** One space, as stored: its place in the tree is its parent and its position among its siblings. */
export const Space = z.object({
  id: SpaceId,
  name: SpaceName,
  /** Null for Home, and for a space at the root of its machine, beside Home: nothing is above it. */
  parentId: SpaceId.nullable(),
  settings: SpaceSettings,
  /** The space whose agent made it, if an agent did: that agent may change its settings wherever it sits in the tree. */
  createdBy: SpaceId.optional(),
});
export type Space = z.infer<typeof Space>;

/** A tree of spaces from Home. Those at the root are listed with Home's children, marked `root`: they aren't under it. */
export type SpaceNode = Omit<Space, "parentId"> & { root?: true; children: SpaceNode[] };
export const SpaceNode: z.ZodType<SpaceNode> = z.lazy(() =>
  z.object({
    id: SpaceId,
    name: SpaceName,
    settings: SpaceSettings,
    root: z.literal(true).optional(),
    children: z.array(SpaceNode),
  }),
);

/** Where a space goes: under `parentId` (null: the root), at `index` among its siblings (default last). */
export const MoveSpaceRequest = z.object({
  parentId: SpaceId.nullable(),
  index: z.number().int().nonnegative().optional(),
});
export type MoveSpaceRequest = z.infer<typeof MoveSpaceRequest>;

/** Moves a space's files and chat from this machine to `host`: with its subspaces, and with the spaces that use the same folder. */
export const MachineMoveRequest = z.object({
  host: z.string().min(1),
  subspaces: z.boolean().default(false),
  sharing: z.boolean().default(false),
});
export type MachineMoveRequest = z.infer<typeof MachineMoveRequest>;

/** What such a move would do. With a blocker it can't be started; a warning says what won't be the same there. */
export const MachineMoveCheck = z.object({
  /** The spaces that would move. */
  spaces: z.array(z.object({ id: SpaceId, name: z.string() })),
  /** The subspaces on this machine, which could go along. */
  subspaces: z.array(z.object({ id: SpaceId, name: z.string() })),
  /** The other spaces that use the same folder, by name. */
  sharing: z.array(z.string()),
  files: z.number().int(),
  bytes: z.number(),
  blockers: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type MachineMoveCheck = z.infer<typeof MachineMoveCheck>;

/** The space's move that's under way, or the last one since Meatspace started; null without one. */
export const MachineMoveStatus = z
  .discriminatedUnion("state", [
    z.object({
      state: z.literal("moving"),
      host: z.string(),
      step: z.enum(["checking", "files", "chat", "starting"]),
      /** How much of the files is there, of about how much. */
      bytes: z.number(),
      total: z.number(),
    }),
    z.object({ state: z.literal("failed"), host: z.string(), error: z.string() }),
    /** `copies`: the folders on this machine, which stay as they were. */
    z.object({ state: z.literal("done"), host: z.string(), copies: z.array(z.string()) }),
  ])
  .nullable();
export type MachineMoveStatus = z.infer<typeof MachineMoveStatus>;

/** Only the name is required; it goes last under Home unless `parentId` says otherwise. */
export const CreateSpaceRequest = MoveSpaceRequest.extend({
  parentId: SpaceId.nullable().default(HOME_SPACE_ID),
  name: NewSpaceName,
  settings: SpaceSettings.omit({ folders: true }).extend({ folder: SpaceFolderChoice.optional() }).default({}),
});
export type CreateSpaceRequest = z.input<typeof CreateSpaceRequest>;

/**
 * A change to a space from its settings: only what's given changes. A null role or model unsets it
 * (no role; the agent CLI's own model). The folder is Auto or an Existing folder: a folder Meatspace
 * made is never picked again. A new host needs a folder once the space has one or a chat: Auto there is the folder it
 * had on that host before, if it had one. Host, folder and agent
 * CLI apply when the space's agent next starts;
 * permission mode and model switch its running agent too. A null description clears it, so the
 * automatic one counts again; a null preamble clears it.
 */
export const UpdateSpaceRequest = z.strictObject({
  name: NewSpaceName.optional(),
  settings: z
    .strictObject({
      folder: z.discriminatedUnion("kind", [AutoFolderChoice, ExistingFolderChoice]),
      host: SpaceSettings.shape.host.unwrap(),
      role: SpaceSettings.shape.role.unwrap().nullable(),
      agentCli: SpaceSettings.shape.agentCli.unwrap(),
      permissionMode: SpaceSettings.shape.permissionMode.unwrap(),
      model: SpaceSettings.shape.model.unwrap().nullable(),
      effort: SpaceSettings.shape.effort.unwrap(),
      hearAboutSubspaces: HearAboutSubspaces,
      description: SpaceSettings.shape.description.unwrap().nullable(),
      preamble: SpaceSettings.shape.preamble.unwrap().nullable(),
      /** A null color unsets it, so the space takes its parent's. */
      color: SpaceColor.nullable(),
      /** The "needs you" mark: true sets it, false clears it. */
      needsYou: z.boolean(),
      /** All of the space's tags, replacing the old ones. */
      tags: z.array(z.string().trim().min(1)),
      /** Points the space's site at another folder in its folder; only a space that has a site. */
      siteFolder: InnerFolder,
    })
    .partial()
    .optional(),
});
export type UpdateSpaceRequest = z.infer<typeof UpdateSpaceRequest>;

/** Creates the space's site in a new folder (POST /api/spaces/:id/site); a folder that's already there is refused. */
export const CreateSiteRequest = z.object({ folder: InnerFolder });
export type CreateSiteRequest = z.infer<typeof CreateSiteRequest>;

/** Where a space's site is served: its permalink, with the page's path after it. */
export const sitePath = (spaceId: string, page = "") => `/site/${spaceId}/${page}`;

export const WriteSpaceDocRequest = z.object({ text: z.string() });
export type WriteSpaceDocRequest = z.infer<typeof WriteSpaceDocRequest>;

/**
 * A file attached to a message (POST /api/spaces/:id/attachments), its bytes as base64. It's saved
 * on the space's host under a name not taken yet, in Meatspace's own `data/attachments/<space id>` folder here or
 * `~/.meatspace/attachments/<space id>` on another host, never in the space's folder (often a git repo).
 */
export const AttachRequest = z.object({ name: z.string().trim().min(1).max(200), data: z.base64() });
export type AttachRequest = z.infer<typeof AttachRequest>;

/** Where an attachment was saved: its full path on the space's host, which the message gives the agent. */
export const Attachment = z.object({ path: z.string() });
export type Attachment = z.infer<typeof Attachment>;

/**
 * What deleting a space takes with it: how many spaces under it go too, and whether "also delete
 * its files" would remove anything (some of their folders that Meatspace made have files in them).
 */
export const SpaceDeletion = z.object({
  /** Everything under the space, each with its machine when it names one. */
  subspaces: z.array(z.object({ id: SpaceId, name: z.string(), host: z.string().optional() })),
  files: z.boolean(),
});
export type SpaceDeletion = z.infer<typeof SpaceDeletion>;

/** What a delete answers: the folders Meatspace made that stayed (a worktree with unmerged work), each with why. */
export const SpaceDeleted = z.object({ kept: z.array(z.object({ path: z.string(), reason: z.string() })) });
export type SpaceDeleted = z.infer<typeof SpaceDeleted>;

/** A space's tabs, as its URL names them. */
export const SpaceTab = z.enum(["chat", "files", "site", "terminals", "tracker", "tasks", "subspaces", "summary"]);
export type SpaceTab = z.infer<typeof SpaceTab>;

/** A space's tab pinned to the row at the top. */
export const Pin = z.object({ space: SpaceId, tab: SpaceTab });
export type Pin = z.infer<typeof Pin>;

/** The pins, in the row's order. */
export const Pins = z.object({ pins: z.array(Pin) });
export type Pins = z.infer<typeof Pins>;

/**
 * `pins` with `pin` moved to where `over` is, those between closing up; as it was if either isn't in it. Pins
 * that don't show in the row keep their order among the rest.
 */
export function movePin(pins: Pin[], pin: Pin, over: Pin): Pin[] {
  const at = ({ space, tab }: Pin) => pins.findIndex((p) => p.space === space && p.tab === tab);
  const [from, to] = [at(pin), at(over)];
  const moved = pins[from];
  if (!moved || to < 0) return pins;
  const next = pins.toSpliced(from, 1);
  next.splice(to, 0, moved);
  return next;
}
