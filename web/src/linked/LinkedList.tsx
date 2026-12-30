import type { LinkedMachine } from "@meatspace/shared";
import { useState } from "react";
import type { Spaces } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { StateIndicator } from "../ui/State";
import { useStoredFlag } from "../ui/storedFlag";
import { ShareDialog } from "./ShareDialog";
import "./linked.css";

type LinkedSpaceRow = LinkedMachine["spaces"][number];
export type OpenLinked = { machine: string; space: string };

/** Each space with how far down it is, parents before their children. */
function inTreeOrder(spaces: LinkedSpaceRow[]): { space: LinkedSpaceRow; depth: number }[] {
  const ids = new Set(spaces.map((s) => s.id));
  const seen = new Set<string>();
  const under = (parent: string | undefined, depth: number): { space: LinkedSpaceRow; depth: number }[] =>
    spaces
      .filter((s) => (s.parentId && ids.has(s.parentId) ? s.parentId : undefined) === parent)
      .flatMap((space) => {
        // What the other side says need not be a tree.
        if (seen.has(space.id)) return [];
        seen.add(space.id);
        return [{ space, depth }, ...under(space.id, depth + 1)];
      });
  return under(undefined, 0);
}

function Machine({
  linked,
  data,
  open,
  onOpen,
}: {
  linked: LinkedMachine;
  data: Spaces;
  open?: OpenLinked;
  onOpen: (to: OpenLinked) => void;
}) {
  const { machine, reachable, spaces } = linked;
  const [closed, setClosed] = useStoredFlag(`meatspace.linkedClosed.${machine}`);
  const [sharing, setSharing] = useState(false);
  const unread = spaces.some((s) => s.unread);
  return (
    <section aria-label={`Spaces on ${machine}`}>
      <Row
        raised
        muted={!reachable}
        icons={
          <IconButton
            name={closed ? "right" : "down"}
            label={`${closed ? "Expand" : "Collapse"} ${machine}`}
            aria-expanded={!closed}
            className="ghost"
            onClick={() => setClosed(!closed)}
          />
        }
        actions={
          <>
            {closed && unread && <StateIndicator state="new" dot />}
            {!reachable && <span className="ms-linked-note">unreachable</span>}
            <IconButton
              name="share"
              label={`Spaces ${machine} can message`}
              className="ghost ms-linked-share"
              onClick={() => setSharing(true)}
            />
          </>
        }
      >
        {machine}
      </Row>
      {!closed &&
        inTreeOrder(spaces).map(({ space, depth }) => (
          <Row
            key={space.id}
            depth={depth}
            // Muted grey can't be read on the selection's fill.
            muted={!reachable && !(open?.machine === machine && open.space === space.id)}
            icons={
              <span className="ms-icon">
                {/* What it was doing when last heard isn't what it's doing now. */}
                <StateIndicator state={space.unread ? "new" : reachable ? space.state : "idle"} dot />
              </span>
            }
            selected={open?.machine === machine && open.space === space.id}
            onOpen={() => onOpen({ machine, space: space.id })}
          >
            {space.name}
          </Row>
        ))}
      {sharing && <ShareDialog linked={linked} data={data} onClose={() => setSharing(false)} />}
    </section>
  );
}

/** The spaces of the Meatspaces this one is linked to, apart from its own, by machine. */
export function LinkedList({
  linked,
  ...props
}: {
  linked: LinkedMachine[];
  data: Spaces;
  open?: OpenLinked;
  onOpen: (to: OpenLinked) => void;
}) {
  if (!linked.length) return null;
  return (
    <div className="ms-nav-linked">
      {linked.map((l) => (
        <Machine key={l.machine} linked={l} {...props} />
      ))}
    </div>
  );
}
