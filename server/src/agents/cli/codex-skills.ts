import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { SkillOverrides } from "@meatspace/shared";
import { parseFrontmatter } from "../../frontmatter";

/**
 * Claude Code's skills for Codex, without a copy: `<dir>/.agents/skills` links to each skill in `skills`
 * that isn't turned off, and codex-acp gives a session the skills of its additional directories. Returns
 * `dir` to pass as one with the linked skills (the adapter lists no command for a linked skill, so they're
 * needed for the `/` menu), or undefined if there's no skill.
 */
export function linkSkills(skills: string, dir: string, overrides: SkillOverrides) {
  const links = join(dir, ".agents", "skills");
  rmSync(links, { recursive: true, force: true });
  const linked = linkedSkills(skills, overrides);
  if (!linked.length) return undefined;
  mkdirSync(links, { recursive: true });
  for (const { name } of linked) symlinkSync(join(skills, name), join(links, name));
  return { dir, skills: linked };
}

/** The skills in `skills` that aren't turned off. */
export const linkedSkills = (skills: string, overrides: SkillOverrides = {}) =>
  existsSync(skills)
    ? readdirSync(skills)
        .filter((n) => overrides[n] !== "off" && existsSync(join(skills, n, "SKILL.md")))
        .map((name) => ({ name, description: descriptionOf(join(skills, name, "SKILL.md")) }))
    : [];

function descriptionOf(file: string): string {
  try {
    return String(parseFrontmatter(readFileSync(file, "utf8")).data.description ?? "");
  } catch {
    return "";
  }
}
