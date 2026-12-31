import { SpaceTree } from "@meatspace/shared";
import { type Space, type Spaces, spacesFrom, viewOf } from "../spaces/spaces";
import { usePolled } from "../usePolled";
import { atOther, linkedId } from "./address";

// The spaces of a linked Meatspace that lets this one's user operate them, as this App knows them.

/** How often they're read again, as this Meatspace's own are. */
const POLL_MS = 3000;

const parse = (body: unknown) => spacesFrom(SpaceTree.parse(body));

/** A space there, and whether its agent CLI waits for a login, which is done on that machine. */
export type Operated = Space & { loggedOut?: true };

/**
 * The other one's space as the chat takes one: under both ids, and with its CLI's login left to its own machine. Its
 * folder's path is that machine's, which only names what's in it.
 */
function operated(link: string, { loginRequired, parent, children, ...space }: Space): Operated {
  return {
    ...space,
    ...(loginRequired && { loggedOut: true }),
    id: linkedId(link, space.id),
    ...(parent && { parent: linkedId(link, parent) }),
    children: children.map((child) => linkedId(link, child)),
  };
}

export function useOperatedSpaces(link: string) {
  const { value, error, refresh } = usePolled(atOther(link, "spaces"), parse, POLL_MS);
  const spaces = value?.map((s) => operated(link, s)) as [Operated, ...Operated[]] | undefined;
  const changed = async () => void (await refresh());
  const view: Spaces | undefined = spaces && viewOf(spaces, undefined, changed, false);
  return { spaces, view, error, refresh, changed };
}
