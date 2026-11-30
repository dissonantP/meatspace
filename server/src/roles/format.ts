import { isDeepStrictEqual } from "node:util";
import { RoleFields } from "@meatspace/shared";
import { Document } from "yaml";
import { FrontmatterError, parseFrontmatter } from "../frontmatter";

/**
 * A role file: YAML frontmatter between `---` lines, then the prompt as Markdown. It's a superset
 * of Claude Code's subagent format. Edits go through the YAML document, so comments, field order
 * and unknown fields survive a save.
 */

export class RoleFormatError extends FrontmatterError {}

export type ParsedRole = { fields: RoleFields; doc: Document };

export function parseRole(text: string): ParsedRole {
  const { doc, data, body } = parseFrontmatter(text);
  const prompt = body.replace(/^\s*\n/, "").trimEnd();
  const parsed = RoleFields.safeParse({ ...known(data), prompt });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new RoleFormatError(`${issue?.path.join(".") || "frontmatter"}: ${issue?.message}`);
  }
  return { fields: parsed.data, doc };
}

/** Writes `fields` as a role file, onto `previous` (the parsed old file) if there is one. */
export function serializeRole(fields: RoleFields, previous?: ParsedRole): string {
  const doc = previous?.doc ?? new Document({});
  const old = previous?.fields;
  const set = (key: "name" | "description" | "model" | "permissionMode", value: string | undefined) => {
    if (old && old[key] === value) return;
    if (value === undefined || (key === "description" && value === "")) doc.delete(key);
    else doc.set(key, value);
  };
  set("name", fields.name);
  set("description", fields.description);
  set("model", fields.model);
  set("permissionMode", fields.permissionMode);
  if (!old || !isDeepStrictEqual(old.tools, fields.tools)) {
    if (fields.tools === undefined) doc.delete("tools");
    // Claude Code's own files write tools as a comma-separated string; keep that form if the file used it.
    else if (typeof doc.get("tools") === "string" || !old) doc.set("tools", fields.tools.join(", "));
    else doc.set("tools", fields.tools);
  }
  const prompt = fields.prompt.replace(/^\s*\n/, "").trimEnd();
  return `---\n${doc.toString()}---\n${prompt ? `\n${prompt}\n` : ""}`;
}

/** The known fields of the frontmatter, with `tools` read from either of its forms. */
function known(data: Record<string, unknown>) {
  const { name, description, model, permissionMode, tools } = data;
  return {
    name,
    description: description ?? undefined,
    model: model === null ? undefined : model,
    permissionMode: permissionMode ?? undefined,
    tools:
      typeof tools === "string"
        ? tools
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean)
        : (tools ?? undefined),
  };
}
