import { z } from "zod";

/**
 * Agent instructions on disk: the global `~/.claude/CLAUDE.md` and skills in `~/.claude/skills/`. Each file is read and saved whole, with a version for If-Match.
 */

/** A text file's contents, with its version (a hash of the text, or `absent` for a file that isn't there yet). */
export const InstructionFile = z.object({
  /** Where it is on disk. */
  path: z.string(),
  body: z.string(),
  version: z.string(),
});
export type InstructionFile = z.infer<typeof InstructionFile>;

/** The version of a file that doesn't exist; saving with it creates the file, but never over one made since. */
export const ABSENT_VERSION = "absent";

export const SaveInstructionFileRequest = z.object({ body: z.string() });
export type SaveInstructionFileRequest = z.infer<typeof SaveInstructionFileRequest>;

/** A skill's folder name: lowercase letters, digits and dashes, as Claude Code names skills. */
export const SkillName = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "skill names are lowercase letters, digits and dashes")
  .max(64, "skill names are at most 64 characters");

/**
 * How visible a skill is to agents, as Claude Code's `skillOverrides` setting has it. "off" hides it
 * from Claude's list and the / menu and blocks invoking it. A skill with no entry has no override.
 */
export const SkillVisibility = z.enum(["on", "name-only", "user-invocable-only", "off"]);
export type SkillVisibility = z.infer<typeof SkillVisibility>;
/** The overrides Meatspace passes to every session it starts, by skill name. */
export const SkillOverrides = z.record(SkillName, SkillVisibility);
export type SkillOverrides = z.infer<typeof SkillOverrides>;
/** Sets one skill's visibility; null removes its override. */
export const SetSkillVisibilityRequest = z.object({ visibility: SkillVisibility.nullable() });

/** A skill in the list: its name and the `description` from its SKILL.md, if it has one. */
export const SkillSummary = z.object({
  name: z.string(),
  description: z.string().optional(),
  /** A hook's folder, which is among the skills without being one. */
  hook: z.boolean().optional(),
});
export type SkillSummary = z.infer<typeof SkillSummary>;

/** Makes `skills/<name>/SKILL.md` with `name` and `description` frontmatter, and the body as its instructions. */
export const CreateSkillRequest = z.object({
  name: SkillName,
  description: z.string().trim().min(1),
  body: z.string().default(""),
});
export type CreateSkillRequest = z.infer<typeof CreateSkillRequest>;

/** A skill's text files, as paths relative to its folder (secrets and hidden files left out). */
export const SkillFiles = z.array(z.string());

/** The Claude folder the instructions, skills, output styles and roles live in, as it's shown (`~` for the home folder). */
export const ClaudeFolder = z.object({ path: z.string() });
export type ClaudeFolder = z.infer<typeof ClaudeFolder>;

/**
 * A Markdown file with `name` and `description` frontmatter (a skill's SKILL.md, an output style),
 * as its fields and the text after the frontmatter. Other frontmatter is kept when it's saved.
 */
export const DescribedFile = z.object({
  path: z.string(),
  name: z.string(),
  description: z.string(),
  body: z.string(),
  version: z.string(),
});
export type DescribedFile = z.infer<typeof DescribedFile>;

/** A described file's edit: its name stays (it's the skill's folder, or what selects the output style). */
export const SaveDescribedFileRequest = z.object({ description: z.string(), body: z.string() });
export type SaveDescribedFileRequest = z.infer<typeof SaveDescribedFileRequest>;

/** An output style's file name in `output-styles/`, without `.md`. */
export const OutputStyleId = SkillName;

/**
 * An output style in the list: Claude Code's own (built in, nothing to edit) or a file in
 * `output-styles/`. Its `name` is what the active style setting names.
 */
export const OutputStyleSummary = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  builtin: z.literal(true).optional(),
  /** Why its file can't be read as a style; it's listed so it can still be deleted. */
  error: z.string().optional(),
});
export type OutputStyleSummary = z.infer<typeof OutputStyleSummary>;

/** The output styles, and the name of the active one (`outputStyle` in the Claude folder's settings.json). */
export const OutputStyleList = z.object({ styles: z.array(OutputStyleSummary), active: z.string() });
export type OutputStyleList = z.infer<typeof OutputStyleList>;

export const CreateOutputStyleRequest = z.object({
  id: OutputStyleId,
  name: z.string().trim().min(1),
  description: z.string().trim().default(""),
  body: z.string().default(""),
});
export type CreateOutputStyleRequest = z.infer<typeof CreateOutputStyleRequest>;

export const SetActiveOutputStyleRequest = z.object({ name: z.string().min(1) });
