import type { LinkInfo } from "@meatspace/shared";
import { LinkedSpaceView } from "./LinkedSpaceView";
import { OperatedSpace } from "./OperatedSpace";

/** A space of a linked Meatspace: operated as one of this one's own, if it lets this one, else its chat alone. */
export function LinkedSpace({ link, info, space }: { link: string; info?: LinkInfo; space: string }) {
  return info?.operate ? (
    <OperatedSpace link={link} name={info.name} space={space} />
  ) : (
    <LinkedSpaceView link={link} name={info?.name} space={space} writes={info?.writes} />
  );
}
