// The sidebar's one tree, with a part for each machine: every space is under the machine it runs on, and one whose
// parent runs on another is at the top of its own. Where a space shows is all this changes.

import { HOME_SPACE_ID } from "@meatspace/shared";
import { isMeatspaceHost, meatspaceHost } from "../meatspaceHost";
import { machineOf } from "../spaces/machine";
import type { Space, Spaces } from "../spaces/spaces";

/** The key in the expanded set that says a machine's part is closed. */
export const closedKey = (host: string) => `closed:${host}`;

/** The part a space shows in: its machine's. Home is Meatspace's own machine's row, wherever its agent runs. */
export const partOf = (s: Space) => (s.id === HOME_SPACE_ID ? meatspaceHost() : machineOf(s));

export const sameMachine = (a: Space, b: Space) => partOf(a) === partOf(b);

/**
 * The space one shows under in the tree: its parent, if on the same machine. Home is its machine's row, so what else
 * is at the top of that part, its parent running elsewhere, shows under Home.
 */
export function shownParent(data: Spaces, s: Space): Space | undefined {
  const parent = data.space(s.parent);
  if (parent && sameMachine(parent, s)) return parent;
  return s.id !== HOME_SPACE_ID && isMeatspaceHost(partOf(s)) ? data.space(HOME_SPACE_ID) : undefined;
}

/** What shows under a space: its own subspaces first. */
export function shownUnder(data: Spaces, s: Space): Space[] {
  const under = (data.spaces ?? []).filter((c) => shownParent(data, c)?.id === s.id);
  return under.sort((a, b) => Number(b.parent === s.id) - Number(a.parent === s.id));
}

export type Machine = { host: string; spaces: Space[]; roots: Space[] };

/** The machines with spaces, Meatspace's own first, each with the spaces at the top of its part. */
export function machinesOf(data: Spaces): Machine[] {
  const by = new Map<string, Machine>();
  for (const space of data.spaces ?? []) {
    const host = partOf(space);
    const machine = by.get(host) ?? { host, spaces: [], roots: [] };
    by.set(host, machine);
    machine.spaces.push(space);
    if (!shownParent(data, space)) machine.roots.push(space);
  }
  return [...by.values()].sort(
    (a, b) => Number(isMeatspaceHost(b.host)) - Number(isMeatspaceHost(a.host)) || a.host.localeCompare(b.host),
  );
}
