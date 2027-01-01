import type { z } from "zod";
import { isLinkedOrigin, linkOrigin, readOrigin } from "../agents/off-machine";

// What each store does when spaces are handed to another Meatspace (task 537): each gives what it has of them, takes
// it on the other side, and drops it where they were, so none is forgotten.

/** What's being handed over: the spaces, their agents' sessions, and the activity logs that are theirs. */
export type Handed = {
  spaces: ReadonlySet<string>;
  sessions: ReadonlySet<string>;
  logs: ReadonlySet<string>;
};

/**
 * What taking them needs of this side. A part is another machine's word: nothing in it is this user's, and ids and
 * paths are checked here. The spaces are imported first, as some stores drop what's of a space they don't have.
 */
export type Arrival = Handed & {
  /** The space the handed ones whose parent stays behind go under. */
  under: string;
  /** This side's link to the old Meatspace. */
  from: string;
  /** An origin as the old Meatspace kept it, for words of the space `space`, as it's kept here (see arrivingOrigin). */
  origin(kept: string | undefined, space: string | undefined): string | undefined;
  /** What a workflow of theirs is here; undefined for one that isn't coming. */
  workflow(id: string): string | undefined;
  /** What a role of theirs is here. */
  role(id: string): string;
  /** A message or prompt, its leading `/name` following a workflow that arrives under another name. */
  words(text: string): string;
  /** The permission mode, no looser than one arriving may be; one is given for none. */
  mode(mode: string | undefined): string;
  /** The folder, if agents here may work in it; throws otherwise. */
  folder(path: string): string;
  /** Whether there's nothing at the path here: a space whose folder is gone arrives without one. */
  gone(path: string): boolean;
  /** The sessions whose conversation can't go on here: their agents start new ones, their chats staying. */
  lost: ReadonlySet<string>;
};

export type SpaceState<T> = {
  schema: z.ZodType<T>;
  export(handed: Handed): T;
  /**
   * Adds what isn't here yet and changes nothing that is, so a cut-off hand-over can be run again, and no record of
   * this side's is replaced by one that carries its id.
   */
  import(part: T, arrival: Arrival): void;
  drop(handed: Handed): void;
};

/**
 * What a handed space's words were is kept as said here (undefined). All else, including an origin that's missing or
 * unknown, is the old Meatspace's, over the link `from`: never taken for this one's. What another machine than the old
 * one said counts no freer than a limited agent's there, as its level isn't known here. `machine`: the one the spaces
 * are on (see Bundle), whose agents' words in them are this machine's own, also where they were kept before they named
 * the space.
 */
export const arrivingOrigin = (moved: ReadonlySet<string>, from: string, machine?: string): Arrival["origin"] => {
  return (kept, space) => {
    const own = !!space && moved.has(space);
    if (kept === undefined) return own ? undefined : linkOrigin(from);
    if (own && kept === machine) return undefined;
    const there = isLinkedOrigin(kept) ? undefined : readOrigin(kept).spaceId;
    return there && moved.has(there) ? undefined : linkOrigin(from, "limited");
  };
};

/** `kept`, and those of `arriving` whose key it doesn't have yet, each key once. */
export const addNew = <T>(kept: readonly T[], arriving: readonly T[], key: (item: T) => string): T[] => {
  const keys = new Set(kept.map(key));
  return [...kept, ...arriving.filter((item) => !keys.has(key(item)) && !!keys.add(key(item)))];
};
