/**
 * Drops the MEATSPACE_* and MEATSTICK_* settings (and the MEATSPACE/MEATSTICK markers) an agent session
 * inherits from the live service (but not MEATSPACE_E2E_*, which are the e2e run's own), so tests and e2e servers start from their own config, not the live one's.
 */
export function cleanEnv(env: NodeJS.ProcessEnv = process.env) {
  for (const name of Object.keys(env))
    if (/^MEAT(SPACE|STICK)(_|$)/.test(name) && !name.startsWith("MEATSPACE_E2E_")) delete env[name];
}
