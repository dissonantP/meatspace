import { execFileSync } from "node:child_process";
import { hcEnv, withHc } from "../playwright.config";

/** Stops the run's own herdr-core (playwright.config.ts), ending the terminals the tests left. */
export default function teardown() {
  if (process.env.MEATSPACE_E2E_URL || !withHc) return;
  execFileSync("hc", ["server", "stop"], { env: { ...process.env, ...hcEnv }, stdio: "ignore" });
}
