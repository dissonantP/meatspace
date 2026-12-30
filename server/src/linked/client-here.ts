import type { Taking } from "@meatspace/shared";
import { clientDir, loadClientConfig } from "../client/config";

/** What the client on this machine, if there's one, lets the Meatspace it works for set here. */
export function clientHere(): Taking["client"] {
  try {
    const config = loadClientConfig(clientDir());
    if (!config) return undefined;
    const { sharedInstructions: sharing, claudeAccounts: accounts } = config;
    return sharing || accounts ? { sharing, accounts } : undefined;
  } catch {
    return undefined;
  }
}
