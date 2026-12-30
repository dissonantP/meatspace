import type { LinkInfo } from "@meatspace/shared";
import { LoadingState } from "../ui/StatePatterns";
import { LinkedSpaceView } from "./LinkedSpaceView";
import { OperatedSpace } from "./OperatedSpace";

type Props = {
  link: string;
  info?: LinkInfo;
  space: string;
  /** Whether the links are still being read, so what this one may do isn't known yet. */
  loading: boolean;
};

/** A space of a linked Meatspace: operated as one of this one's own, if it lets this one, else its chat alone. */
export function LinkedSpace({ link, info, space, loading }: Props) {
  if (loading)
    return (
      <section className="ms-space">
        <LoadingState />
      </section>
    );
  return info?.operate ? (
    <OperatedSpace link={link} name={info.name} space={space} />
  ) : (
    <LinkedSpaceView link={link} name={info?.name} space={space} writes={info?.writes} />
  );
}
