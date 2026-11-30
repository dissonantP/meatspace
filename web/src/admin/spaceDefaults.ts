import { SpaceDefaults } from "@meatspace/shared";
import { api, putJson } from "../api";

/** The defaults for new spaces, which Admin › Agent CLIs and Admin › Reporting each edit a part of. */
const DEFAULTS_URL = "/api/settings/space-defaults";
export const getDefaults = async () => SpaceDefaults.parse(await (await api(DEFAULTS_URL)).json());
const putDefaults = async (d: SpaceDefaults) => SpaceDefaults.parse(await (await putJson(DEFAULTS_URL, d)).json());
/**
 * Saves one panel's part over the defaults as they are now, not as the panel loaded them: the
 * other panel may have saved its part since. `part` gets them and gives them back with its fields set.
 */
export const saveDefaults = async (part: (now: SpaceDefaults) => SpaceDefaults) =>
  putDefaults(part(await getDefaults()));
