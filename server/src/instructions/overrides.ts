import type { SkillOverrides, SkillVisibility } from "@meatspace/shared";
import { editSettings, loadSettings } from "../settings";

/**
 * Admin › Skills' visibility: each skill's override, kept in settings.json's `skillOverrides` and
 * read whenever a session starts or loads (see sessionMeta), so a change reaches every session
 * from its next start or wake. A skill with no entry has no override.
 */
export class SkillOverridesSetting {
  constructor(private readonly configDir: string) {}

  get(): SkillOverrides {
    return loadSettings(this.configDir).skillOverrides;
  }

  /** Sets the skill's visibility, or removes its override with null. */
  set(name: string, visibility: SkillVisibility | null): SkillOverrides {
    editSettings(this.configDir, (raw) => {
      const { [name]: _, ...rest } = (raw.skillOverrides ?? {}) as SkillOverrides;
      raw.skillOverrides = visibility ? { ...rest, [name]: visibility } : rest;
    });
    return this.get();
  }
}
