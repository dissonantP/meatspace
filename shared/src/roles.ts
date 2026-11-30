import { z } from "zod";

/** Role ids are their file names: `~/.claude/agents/<id>.md`, within the 255-byte file name limit. */
export const RoleId = z
  .string()
  .max(255 - ".md".length)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "ids are lowercase letters, digits and dashes");

/**
 * The fields of a role (an agent template), a superset of Claude Code's subagent format. The
 * body of the file is the prompt. Fields we don't know are kept in the file but not shown here.
 */
export const RoleFields = z.object({
  name: z.string().min(1),
  description: z.string().default(""),
  /** A model alias or id the agent offers, e.g. `sonnet`. Unset (or `inherit`) keeps the default. */
  model: z.string().min(1).optional(),
  /**
   * The permission mode agents from this role start in (Claude Code's `permissionMode`, e.g. `plan`).
   * Unset starts them in the server's default.
   */
  permissionMode: z.string().min(1).optional(),
  /** Tool names. Unset means every tool. A comma-separated string in the file is read as a list. */
  tools: z.array(z.string().min(1)).optional(),
  prompt: z.string(),
});
export type RoleFields = z.infer<typeof RoleFields>;

export const Role = RoleFields.extend({
  id: RoleId,
  /** A hash of the file. Updates and deletes send it as If-Match. */
  version: z.string(),
  /** It's the default role (a Meatspace setting, not in the file). */
  default: z.literal(true).optional(),
});
export type Role = z.infer<typeof Role>;

/** A role file that doesn't parse, listed with its error so the rest of the list still works. */
export const BadRole = z.object({ id: z.string(), version: z.string(), error: z.string() });
export type BadRole = z.infer<typeof BadRole>;

export const RoleList = z.array(z.union([Role, BadRole]));
export type RoleList = z.infer<typeof RoleList>;

export const CreateRoleRequest = RoleFields.extend({ id: RoleId });
export type CreateRoleRequest = z.infer<typeof CreateRoleRequest>;

/** Replaces the role's fields; fields the file has that we don't know are kept. */
export const UpdateRoleRequest = RoleFields;
export type UpdateRoleRequest = z.infer<typeof UpdateRoleRequest>;
