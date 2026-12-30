// The sidebar's one tree, with a part for each machine: every space is under the machine it runs on, and one whose
// parent runs on another is at the top of its own. Where a space shows is all this changes.
import { isMeatspaceHost } from "../meatspaceHost";
import { machineOf } from "../spaces/machine";
import type { Space, Spaces } from "../spaces/spaces";

/** The key in the expanded set that says a machine's part is closed. */
export const closedKey = (host: string) => `closed:${host}`;

export const sameMachine = (a: Space, b: Space) => machineOf(a) === machineOf(b);

export type Machine = { host: string; spaces: Space[]; roots: Space[] };

/** The machines with spaces, Meatspace's own first, each with the spaces at the top of its part. */
export function machinesOf(data: Spaces): Machine[] {
  const by = new Map<string, Machine>();
  for (const space of data.spaces ?? []) {
    const host = machineOf(space);
    const machine = by.get(host) ?? { host, spaces: [], roots: [] };
    by.set(host, machine);
    machine.spaces.push(space);
    const parent = data.space(space.parent);
    if (!parent || !sameMachine(parent, space)) machine.roots.push(space);
  }
  return [...by.values()].sort(
    (a, b) => Number(isMeatspaceHost(b.host)) - Number(isMeatspaceHost(a.host)) || a.host.localeCompare(b.host),
  );
}
