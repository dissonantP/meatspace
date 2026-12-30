import type { Task } from "@meatspace/shared";
import type { MachineLevels } from "../machines/levels";
import type { Links } from "./links";

/**
 * Why a schedule a link's user wrote doesn't run just now, if it doesn't: it goes on as the user's here only while the
 * link could still write it, with full access and showing where it runs and sends. A removed link changes nothing:
 * what was made over it stays.
 */
export function refusedRun(
  links: Links,
  levels: Pick<MachineLevels, "ofOrigin">,
  { link: id, spaceId, output }: Pick<Task, "link" | "spaceId" | "output">,
): string | undefined {
  const link = id === undefined ? undefined : links.get(id);
  if (!link) return undefined;
  const why =
    !links.live(link) || levels.ofOrigin(links.originOf(link.id)) !== "full"
      ? "doesn't have Full access any more"
      : [spaceId, output?.spaceId].some((space) => space !== undefined && !links.shows(link, space))
        ? "isn't shown its space or its result's space any more"
        : undefined;
  return (
    why &&
    `not run: written over a link that ${why}. It runs again once that's undone, or once its words are changed on the Meatspace that has it`
  );
}
