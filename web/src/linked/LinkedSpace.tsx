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
  /** Opened for its tasks. */
  tasks: boolean;
  /** Reads the links again, whose lists of spaces say what the sidebar shows of them. */
  linkedChanged: () => void;
};

/** A space of a linked Meatspace: operated as one of this one's own, if it lets this one, else its chat alone. */
export function LinkedSpace({ link, info, space, tasks, loading, linkedChanged }: Props) {
  if (loading)
    return (
      <section className="ms-space">
        <LoadingState />
      </section>
    );
  return info?.operate ? (
    <OperatedSpace
      link={link}
      name={info.name}
      linkedChanged={linkedChanged}
      tasks={tasks}
      off={!info.on || info.changed}
      space={space}
      // A release from before doesn't say a space's "needs you" mark, nor take it from here.
      marks={info.spaces.find((s) => s.id === space)?.needsYou !== undefined}
    />
  ) : (
    <LinkedSpaceView link={link} name={info?.name} space={space} writes={info?.writes} />
  );
}
