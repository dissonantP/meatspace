import { HOME_SPACE_ID, type LinkInfo } from "@meatspace/shared";
import { useEffect, useState } from "react";
import { branch, LINKED_DROP } from "../navigator/FolderTree";
import { MachineHeader, PartMark } from "../navigator/MachineHeader";
import { Lines } from "../navigator/SpaceRow";
import { OfflineMark } from "../spaces/HostOffline";
import { machineOf } from "../spaces/machine";
import { needsYouItem } from "../spaces/needsYouItem";
import type { Spaces } from "../spaces/spaces";
import { IconButton } from "../ui/Icon";
import { NeedsYouMark } from "../ui/NeedsYouMark";
import { Row, type RowProps } from "../ui/Row";
import { StateIndicator } from "../ui/State";
import { ErrorState } from "../ui/StatePatterns";
import { useStoredFlag } from "../ui/storedFlag";
import { useTree } from "../ui/tree";
import { ShareDialog } from "./ShareDialog";
import { useNeedsYou } from "./useNeedsYou";
import "./linked.css";

type LinkedSpaceRow = LinkInfo["spaces"][number];
export type OpenLinked = { link: string; space: string };

/** Drag and drop for a linked Meatspace's rows: nothing moves onto or out of one yet. */
export type NotMoved = (id: string) => RowProps["dnd"];

/** Its spaces as the tree's rows, parents before their children. */
function rowsOf(spaces: LinkedSpaceRow[], isOpen: (s: LinkedSpaceRow) => boolean) {
  const ids = new Set(spaces.map((s) => s.id));
  const seen = new Set<string>();
  // What the other side says need not be a tree.
  const childrenOf = (parent?: LinkedSpaceRow) =>
    spaces.filter((s) => (s.parentId && ids.has(s.parentId) ? s.parentId : undefined) === parent?.id);
  const once = (s: LinkedSpaceRow) => childrenOf(s).filter((c) => !seen.has(c.id) && seen.add(c.id));
  return childrenOf().flatMap((root) => {
    seen.add(root.id);
    return branch(once, isOpen, root);
  });
}

/** A linked space's mark: what it was doing when last heard isn't what it's doing now. */
export function LinkedMark({ space, reachable }: { space: LinkedSpaceRow; reachable: boolean }) {
  if (space.needsYou) return <NeedsYouMark />;
  return (
    <span className="ms-icon">
      <StateIndicator state={space.unread ? "new" : reachable ? space.state : "idle"} dot />
    </span>
  );
}

function Link({
  linked,
  data,
  open,
  onOpen,
  notMoved,
  machines,
  onChanged,
}: {
  linked: LinkInfo;
  data: Spaces;
  open?: OpenLinked;
  onOpen: (to: OpenLinked) => void;
  notMoved?: NotMoved;
  /** This one's machines by name: a link with the same name as one says it's the linked one. */
  machines: ReadonlySet<string>;
  /** Reads the links again. */
  onChanged: () => void;
}) {
  const { id, name, reachable, spaces, operate } = linked;
  const needsYou = useNeedsYou(id, onChanged);
  // Its own root space, where the link shows it: the part's row. The rest of what it shows is under that.
  const home = spaces.find((s) => s.id === HOME_SPACE_ID);
  const rest = spaces.filter((s) => s !== home);
  const isPicked = (space: string) => open?.link === id && open.space === space;
  // Not of a release from before, which doesn't say its mark.
  const menuFor = (space: LinkedSpaceRow) =>
    operate && reachable && space.needsYou !== undefined
      ? [needsYouItem(space.needsYou, (marked) => needsYou.set(space.id, marked))]
      : undefined;
  const [closed, setClosed] = useStoredFlag(`meatspace.linkedClosed.${id}`);
  const [sharing, setSharing] = useState(false);
  const tree = useTree(
    rowsOf(rest, () => true).map(({ space, depth }) => ({ id: space.id, depth })),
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
      <MachineHeader
        name={name}
        open={!closed}
        onToggle={() => setClosed(!closed)}
        muted={!reachable && !(home && isPicked(home.id))}
        dnd={notMoved?.(`${LINKED_DROP}${id}`)}
        space={
          home && {
            onOpen: () => onOpen({ link: id, space: home.id }),
            selected: isPicked(home.id),
            menu: menuFor(home),
            menuHeading: name,
          }
        }
        actions={
          <>
            {closed ? <PartMark spaces={spaces} /> : home && <PartMark spaces={[home]} />}
            {machines.has(name) && <span className="ms-linked-note">linked</span>}
            <OfflineMark host={reachable ? undefined : name} />
            <IconButton
              name="share"
              label={`Spaces ${name} gets`}
              className="ghost ms-linked-share"
              onClick={() => setSharing(true)}
            />
          </>
        }
      />
      {needsYou.failed && <ErrorState message={needsYou.failed} onDismiss={needsYou.dismiss} />}
      {!closed &&
        rowsOf(rest, (s) => tree.open(s.id) !== false).map(({ space, depth, hasChildren, lines }) => {
          const isOpen = tree.open(space.id) !== false;
          const selected = isPicked(space.id);
          return (
            <Row
              key={space.id}
              depth={depth}
              // Muted grey can't be read on the selection's fill.
              muted={!reachable && !selected}
              dnd={notMoved?.(`${LINKED_DROP}${id}~${space.id}`)}
              icons={
                <>
                  <Lines lines={lines} />
                  <LinkedMark space={space} reachable={reachable} />
                </>
              }
              actions={
                hasChildren && (
                  <>
                    <IconButton
                      name={isOpen ? "down" : "right"}
                      label={`${isOpen ? "Collapse" : "Expand"} ${space.name}`}
                      aria-expanded={isOpen}
                      className="ghost ms-nav-caret"
                      tabIndex={-1}
                      onClick={() => tree.setOpen(space.id, !isOpen)}
                    />
                    {unreadInside(space.id) && <StateIndicator state="new" dot />}
                  </>
                )
              }
              selected={selected}
              menu={menuFor(space)}
              menuHeading={space.name}
              onOpen={() => onOpen({ link: id, space: space.id })}
            >
              {space.name}
            </Row>
          );
        })}
      {sharing && <ShareDialog link={linked} data={data} onClose={() => setSharing(false)} />}
    </section>
  );
}

/** Whether there's anything of it to list: its spaces, or, for one that came with a machine, which of this one's it gets. */
export const listed = (link: LinkInfo) => link.on && (link.spaces.length > 0 || link.kind === "client");

/** The parts of the tree for the Meatspaces this one is linked to, by link. */
export function LinkedList({
  linked,
  ...props
}: {
  linked: LinkInfo[];
  data: Spaces;
  open?: OpenLinked;
  onOpen: (to: OpenLinked) => void;
  notMoved?: NotMoved;
  onChanged: () => void;
}) {
  const machines = new Set(props.data.spaces?.map(machineOf));
  return linked.filter(listed).map((l) => <Link key={l.id} linked={l} machines={machines} {...props} />);
}
