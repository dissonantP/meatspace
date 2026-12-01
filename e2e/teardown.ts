import { hcEnv, withHc } from "../playwright.config";
import { stopCoreUnits } from "../server/src/terminals/testing/stop-core";

/** Stops the run's own herdr-core (playwright.config.ts) and its units, ending the terminals the tests left. */
export default function teardown() {
  if (process.env.MEATSPACE_E2E_URL || !withHc) return;
  stopCoreUnits(hcEnv.HC_SESSION, { ...process.env, ...hcEnv });
}
