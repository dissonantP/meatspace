import type { LinkInfo } from "@meatspace/shared";
import { useEffect, useState } from "react";
import type { Spaces } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { StateIndicator } from "../ui/State";
import { useStoredFlag } from "../ui/storedFlag";
import { TreeCaret, TreeKeys } from "../ui/TreeItem";
import { useTree } from "../ui/tree";
import { ShareDialog } from "./ShareDialog";
import "./linked.css";

type LinkedSpaceRow = LinkInfo["spaces"][number];
export type OpenLinked = { link: string; space: string };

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

function Link({
  linked,
  data,
  open,
  onOpen,
}: {
  linked: LinkInfo;
  data: Spaces;
  open?: OpenLinked;
  onOpen: (to: OpenLinked) => void;
}) {
  const { id, name, reachable, spaces } = linked;
  const [closed, setClosed] = useStoredFlag(`meatspace.linkedClosed.${id}`);
  const [sharing, setSharing] = useState(false);
  const unread = spaces.some((s) => s.unread);
  const rows = inTreeOrder(spaces);
  const tree = useTree(
    rows.map(({ space, depth }) => ({ id: space.id, depth })),
    { reveal: open?.link === id ? [open.space] : [], storageKey: `meatspace.linkedOpen.${id}` },
  );
  // A space opened from elsewhere (a link, the URL) shows in the list.
  const picked = open?.link === id ? open.space : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another pick opens it, so closing it again stays.
  useEffect(() => {
    if (picked) tree.show(picked);
  }, [picked]);
  /** Whether something closed away inside `space` has updates. */
  const unreadInside = (space: string) =>
    tree.open(space) === false && spaces.some((s) => s.unread && tree.ancestors(s.id).includes(space));
  return (
    <section aria-label={`Spaces on ${name}`}>
      <Row
        raised
        muted={!reachable}
        icons={
          <IconButton
            name={closed ? "right" : "down"}
            label={`${closed ? "Expand" : "Collapse"} ${name}`}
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
              label={`Spaces ${name} gets`}
              className="ghost ms-linked-share"
              onClick={() => setSharing(true)}
            />
          </>
        }
      >
        {name}
      </Row>
      {!closed &&
        rows
          .filter(({ space }) => tree.shown.has(space.id))
          .map(({ space, depth }) => (
            <TreeKeys key={space.id} open={tree.open(space.id)} onToggle={(to) => tree.setOpen(space.id, to)}>
              <Row
                depth={depth}
                // Muted grey can't be read on the selection's fill.
                muted={!reachable && !(open?.link === id && open.space === space.id)}
                icons={
                  <>
                    {tree.branches.size > 0 && (
                      <TreeCaret
                        name={space.name}
                        open={tree.open(space.id)}
                        onToggle={(to) => tree.setOpen(space.id, to)}
                      />
                    )}
                    <span className="ms-icon">
                      {/* What it was doing when last heard isn't what it's doing now. */}
                      <StateIndicator state={space.unread ? "new" : reachable ? space.state : "idle"} dot />
                    </span>
                  </>
                }
                actions={unreadInside(space.id) && <StateIndicator state="new" dot />}
                selected={open?.link === id && open.space === space.id}
                onOpen={() => onOpen({ link: id, space: space.id })}
              >
                {space.name}
              </Row>
            </TreeKeys>
          ))}
      {sharing && <ShareDialog link={linked} data={data} onClose={() => setSharing(false)} />}
    </section>
  );
}

/** Whether there's anything of it to list: its spaces, or, for one that came with a machine, which of this one's it gets. */
const listed = (link: LinkInfo) => link.on && (link.spaces.length > 0 || link.kind === "client");

/** The spaces of the Meatspaces this one is linked to, apart from its own, by link. */
export function LinkedList({
  linked,
  ...props
}: {
  linked: LinkInfo[];
  data: Spaces;
  open?: OpenLinked;
  onOpen: (to: OpenLinked) => void;
}) {
  const links = linked.filter(listed);
  if (!links.length) return null;
  return (
    <div className="ms-nav-linked">
      {links.map((l) => (
        <Link key={l.id} linked={l} {...props} />
      ))}
    </div>
  );
}
