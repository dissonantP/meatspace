import { stopCoreUnits } from "../server/src/terminals/testing/stop-core";

// Stops a herdr-core a killed earlier run left in this namespace: `tsx e2e/hc-stop.ts <session>`.
// The state folder comes in XDG_STATE_HOME, as for the run's own core (playwright.config.ts).
stopCoreUnits(process.argv[2] ?? "", { ...process.env, HC_SOCKET: "", HC_SESSION: process.argv[2] });
