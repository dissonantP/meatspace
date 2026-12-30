import { HostId, SkillName } from "@meatspace/shared";

/** A skill's or hook's name, as a field's `pattern` (see SkillName). */
export const DASHED_PATTERN = "[a-z0-9]+(-[a-z0-9]+)*";

const BAD_CHARACTERS = "Use only lowercase letters, digits and dashes.";
const badCharacters = (name: string) => /[^a-z0-9-]/.test(name);

/** What's wrong with a skill's or hook's name, if anything. */
export function dashedNameProblem(name: string) {
  if (!name) return "Enter a name.";
  if (badCharacters(name)) return BAD_CHARACTERS;
  const parsed = SkillName.safeParse(name);
  if (parsed.success) return undefined;
  return parsed.error.issues.some((i) => i.code === "too_big")
    ? "Use at most 64 characters."
    : "Put a dash only between letters or digits.";
}

/** What's wrong with a host's name, if anything. An empty one is just not filled in yet. */
export function hostNameProblem(name: string) {
  if (!name || HostId.safeParse(name).success) return undefined;
  return badCharacters(name) ? BAD_CHARACTERS : "Start with a letter or digit.";
}
