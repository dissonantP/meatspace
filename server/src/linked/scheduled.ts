import type { Task } from "@meatspace/shared";
import type { MachineLevels } from "../machines/levels";
import type { Links } from "./links";

type Written = Pick<Task, "link" | "spaceId" | "output">;

/**
 * Why what a link's user wrote isn't acted on just now, if it isn't: it counts as the user's here only while the link
 * could still write it, with full access and showing where it runs and sends. A removed link changes nothing: what was
 * made over it stays.
 */
function lapse(
  links: Links,
  levels: Pick<MachineLevels, "ofOrigin">,
  { link: id, spaceId, output }: Written,
): "access" | "shown" | undefined {
  const link = id === undefined ? undefined : links.get(id);
  if (!link) return undefined;
  if (!links.live(link) || levels.ofOrigin(links.originOf(link.id)) !== "full") return "access";
  return [spaceId, output?.spaceId].some((space) => space !== undefined && !links.shows(link, space))
    ? "shown"
    : undefined;
}

const NO_ACCESS = "doesn't have Full access any more";

/** Why a schedule a link's user wrote doesn't run just now, if it doesn't. */
export function refusedRun(links: Links, levels: Pick<MachineLevels, "ofOrigin">, task: Written): string | undefined {
  const lapsed = lapse(links, levels, task);
  const why = lapsed === "access" ? NO_ACCESS : "isn't shown its space or its result's space any more";
  return (
    lapsed &&
    `not run: written over a link that ${why}. It runs again once that's undone, or once its words are changed on the Meatspace that has it`
  );
}

/**
 * The same for a task on the tracker a link's user added or reworded, which nothing is then started on. `output`: the
 * space of an agent that would be given its words, if that's another.
 */
export function refusedStart(links: Links, levels: Pick<MachineLevels, "ofOrigin">, task: Written): string | undefined {
  const lapsed = lapse(links, levels, task);
  const why = lapsed === "access" ? NO_ACCESS : "isn't shown its space any more";
  return (
    lapsed && `Not started: written over a link that ${why}. It starts once that's undone, or once you reword it here`
  );
}
