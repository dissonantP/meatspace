import { MachineList } from "@meatspace/shared";
import { usePolled } from "../usePolled";
import { joinWords } from "./shellWords";

/** How often a machine is looked at again, while its dialog waits for it to connect. */
const POLL_MS = 2000;

const parse = (body: unknown) => MachineList.parse(body);

/** The machines that run the Meatspace client, kept up to date, and the script that installs it; undefined until they load. */
export const useMachines = () => usePolled("/api/machines", parse, POLL_MS);

/**
 * What to run on Meatspace's own machine to install the client on the one that `prefix` reaches, or update it: the script
 * `installer` goes to a shell there. Without `folders`, that machine keeps those it has.
 */
export function installCommand(prefix: readonly string[], installer: string, folders: readonly string[] = []): string {
  const shell = ["sh", ...(folders.length ? ["-s", "--", ...folders.flatMap((f) => ["--folder", f])] : [])];
  // ssh hands the other machine's shell one line, which that splits into words again.
  const overSsh = /(^|\/)ssh$/.test(prefix[0] ?? "");
  return `${joinWords([...prefix, ...(overSsh && folders.length ? [joinWords(shell)] : shell)])} < ${joinWords([installer])}`;
}
