import { MachineList } from "@meatspace/shared";
import { api } from "../api";
import { usePolled } from "../usePolled";
import { joinWords } from "./shellWords";

/** How often a machine is looked at again, while its dialog waits for it to connect. */
const POLL_MS = 2000;

const parse = (body: unknown) => MachineList.parse(body);

/** The machines that run the Meatspace client, kept up to date, and the script that installs it; undefined until they load. */
export const useMachines = () => usePolled("/api/machines", parse, POLL_MS);

/** Has Meatspace update the machine's client itself; how that goes is in the machine's `update`. */
export const startUpdate = (name: string) =>
  api(`/api/machines/${encodeURIComponent(name)}/update`, { method: "POST" });

/**
 * What to run on Meatspace's own machine to install the client on the one that `prefix` reaches, or update it: the script
 * `installer` goes to a shell there. Without `folders`, that machine keeps those it has. `claudeAccounts` lets Meatspace
 * set which Claude account it's on; without it, that stays as it is there.
 */
export function installCommand(
  prefix: readonly string[],
  installer: string,
  { folders = [], claudeAccounts = false }: { folders?: readonly string[]; claudeAccounts?: boolean } = {},
): string {
  const flags = [...folders.flatMap((f) => ["--folder", f]), ...(claudeAccounts ? ["--claude-accounts"] : [])];
  const shell = ["sh", ...(flags.length ? ["-s", "--", ...flags] : [])];
  // ssh hands the other machine's shell one line, which that splits into words again.
  const overSsh = /(^|\/)ssh$/.test(prefix[0] ?? "");
  return `${joinWords([...prefix, ...(overSsh && flags.length ? [joinWords(shell)] : shell)])} < ${joinWords([installer])}`;
}
