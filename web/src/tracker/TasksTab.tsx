import { useBackStep } from "../route";
import type { Spaces } from "../spaces/spaces";
import { Icon, IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { Board } from "./Tracker";

/** A space's Tasks tab: this space's cards, or (from "All tasks") the one across all spaces. */
export function TasksTab({ spaces, spaceId }: { spaces: Spaces; spaceId: string }) {
  const all = useBackStep(`all-tasks:${spaceId}`);
  const shown = all.open ? undefined : spaceId;
  return (
    <>
      <header className="ms-tasks-tab-head">
        {all.open ? (
          <>
            <IconButton name="back" label="Back" className="ghost" onClick={all.leave} />
            <h2>All tasks</h2>
          </>
        ) : (
          <Row icons={<Icon name="right" />} muted onOpen={all.enter}>
            All tasks
          </Row>
        )}
      </header>
      <Board key={shown ?? ""} spaces={spaces} space={shown} />
    </>
  );
}
