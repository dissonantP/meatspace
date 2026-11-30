import type { SpaceDefaults, SpaceSettings } from "@meatspace/shared";
import type { RoleStore } from "../roles/store";
import { editSettings, loadSettings } from "../settings";

/**
 * The app's defaults for new spaces, kept in settings.json's `spaceDefaults`; read from the file on
 * every call, like the default role.
 */
export class SpaceDefaultsSetting {
  constructor(private readonly configDir: string) {}

  get(): SpaceDefaults {
    return loadSettings(this.configDir).spaceDefaults;
  }

  /** Replaces them; spaces that already exist keep what they were created with. */
  set(defaults: SpaceDefaults): SpaceDefaults {
    editSettings(this.configDir, (raw) => {
      raw.spaceDefaults = defaults;
    });
    return this.get();
  }
}

/** What a new space starts with: the app's defaults, and the default role if it's set and still loads. */
export function newSpaceSettings(defaults: SpaceDefaultsSetting, roles: RoleStore): SpaceSettings {
  const id = roles.defaultId();
  const role = id === undefined ? undefined : roles.get(id);
  return { ...defaults.get(), ...(role && "default" in role && { role: role.id }) };
}
