import { SpaceDefaults } from "@meatspace/shared";
import { api, putJson } from "../api";

const DEFAULTS_URL = "/api/settings/space-defaults";
export const getDefaults = async () => SpaceDefaults.parse(await (await api(DEFAULTS_URL)).json());
const putDefaults = async (d: SpaceDefaults) => SpaceDefaults.parse(await (await putJson(DEFAULTS_URL, d)).json());
/**
 * Saves what the form set over the defaults as they are now, not as it loaded them: an agent may have
 * changed one since. `change` gets them and gives them back with its fields set.
 */
export const saveDefaults = async (change: (now: SpaceDefaults) => SpaceDefaults) =>
  putDefaults(change(await getDefaults()));
