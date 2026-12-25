import { type AgentCliId, HOME_SPACE_ID, readyOr, type SpaceDefaults, type SpaceSettings } from "@meatspace/shared";
import type { RoleStore } from "../roles/store";
import { editSettings, loadSettings } from "../settings";
import type { SpaceStore } from "./store";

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

/**
 * What a new space starts with: the app's defaults, and the default role if it's set and still loads.
 * While the default CLI isn't ready and another is, it starts on that one, without the default model,
 * which is a name of the default CLI's.
 */
export function newSpaceSettings(
  defaults: SpaceDefaultsSetting,
  roles: RoleStore,
  ready: AgentCliId[] = [],
): SpaceSettings {
  const id = roles.defaultId();
  const role = id === undefined ? undefined : roles.get(id);
  const { model, ...settings } = defaults.get();
  const agentCli = readyOr(settings.agentCli, ready);
  return {
    ...settings,
    ...(agentCli === settings.agentCli && { model }),
    agentCli,
    ...(role && "default" in role && { role: role.id }),
  };
}

/** Puts Home, made before any CLI was logged in, on one that's ready: for the end of first run. */
export function putHomeOnReadyCli(spaces: SpaceStore, ready: AgentCliId[]) {
  const { agentCli = "claude" } = spaces.get(HOME_SPACE_ID).settings;
  const cli = readyOr(agentCli, ready);
  if (cli !== agentCli) spaces.change(HOME_SPACE_ID, { settings: { agentCli: cli } });
}
