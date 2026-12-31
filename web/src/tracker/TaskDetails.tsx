import type { TrackerCard } from "@meatspace/shared";
import { Link } from "../Link";
import { isPlainClick, keepingNav, navigate } from "../route";
import { Dialog } from "../ui/Dialog";
import { Glyph, IconButton } from "../ui/Icon";
import type { MenuItem } from "../ui/Menu";
import { ErrorState } from "../ui/StatePatterns";
import { TreeCaret, TreeKeys } from "../ui/TreeItem";
import { type TreeNode, useTree } from "../ui/tree";
import { DoneBy, type Places, SpaceTag } from "./Card";
import { lineOf, nameOf, subtasksOf } from "./cardText";
import { COLUMNS } from "./columns";
import { StatusMark } from "./StatusMark";
import "./task-details.css";

const ICON_ONLY = new Set(["edit", "moon", "reset", "trash"]);

/**
 * A card opened: its whole title and what's asked, its space and who's doing it, its subtasks at every level, and what
 * can be done with it.
 */
export function TaskDetails({
  card,
  places,
  actions,
  error,
  onDismiss,
  onClose,
}: {
  card: TrackerCard;
  places: Places;
  actions: MenuItem[];
  /** Why the last action failed. */
  error: string | undefined;
  onDismiss: () => void;
  onClose: () => void;
}) {
  const { status, subtasks } = card;
  const chat = places.chatOf(card);
  const open = () => {
    if (!chat) return;
    onClose();
    navigate(keepingNav(chat));
    places.followed(chat);
  };
  return (
    <Dialog
      // One with no title has what's asked for its name, which is below.
      title={card.title ?? COLUMNS.find(({ list }) => list === status)?.label ?? nameOf(card)}
      onClose={onClose}
      footer={
        <>
          {/* Beside the buttons that can fail, which the body would scroll it away from. */}
          {error && <ErrorState message={error} onDismiss={onDismiss} />}
          {chat && (
            <button type="button" className="primary" onClick={open}>
              Open chat
            </button>
          )}
          {actions.map(({ label, icon, danger, onSelect }) =>
            // What's done most is said; the rest is its icon, so they fit one line.
            icon && ICON_ONLY.has(icon) ? (
              <IconButton
                key={label}
                name={icon}
                label={label}
                className={danger ? "ms-details-danger" : undefined}
                onClick={() => onSelect(null)}
              />
            ) : (
              <button key={label} type="button" onClick={() => onSelect(null)}>
                {icon && <Glyph name={icon} />}
                {label}
              </button>
            ),
          )}
        </>
      }
    >
      {/* Following a link in it leaves the dialog behind. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the links take the keyboard. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: a link's Enter is a click. */}
      <div className="ms-details" onClick={(e) => (e.target as Element).closest("a") && isPlainClick(e) && onClose()}>
        <p className="ms-details-state" data-status={status}>
          <StatusMark status={status} end={card.end} />
          <span>{lineOf(card, Date.now(), true)}</span>
        </p>
        <div className="ms-details-spaces">
          <SpaceTag space={card.space} to={places.tasksOf(card)} />
          <DoneBy card={card} places={places} />
        </div>
        {subtasks && (
          <div>
            <h3>{subtasksOf(card, subtasks)}</h3>
            <SubtaskTree cards={subtasks} places={places} asked={card.ask?.text} />
          </div>
        )}
      </div>
    </Dialog>
  );
}

type SubtasksProps = { cards: TrackerCard[]; places: Places; asked: string | undefined };

/** Each card and those under it, in tree order. */
const nodesOf = (cards: TrackerCard[], depth = 0): TreeNode[] =>
  cards.flatMap((c) => [{ id: c.key, depth }, ...nodesOf(c.subtasks ?? [], depth + 1)]);

/** The subtasks as a tree, the deeper ones closed. */
function SubtaskTree(props: SubtasksProps) {
  const tree = useTree(nodesOf(props.cards));
  return <Subtasks {...props} tree={tree} />;
}

/** Each with its mark, how it stands and its space; its title opens its chat. What's `asked` is above already. */
function Subtasks({ cards, places, asked, tree }: SubtasksProps & { tree: ReturnType<typeof useTree> }) {
  return (
    <ul className="ms-subtasks">
      {cards.map((card) => {
        const to = places.chatOf(card);
        // With no title, what's asked is its name, and this is where all of it is read.
        const name = card.title ?? lineOf(card, Date.now(), card.ask?.text !== asked);
        const open = tree.open(card.key);
        const setOpen = (to: boolean) => tree.setOpen(card.key, to);
        return (
          <li key={card.key}>
            <TreeKeys
              open={open}
              onToggle={setOpen}
              className={tree.branches.size ? "ms-subtask ms-subtask-branching" : "ms-subtask"}
            >
              {tree.branches.size > 0 && <TreeCaret name={name} open={open} onToggle={setOpen} />}
              <StatusMark status={card.status} end={card.end} />
              {to ? (
                <Link
                  to={to}
                  keepNav
                  className="ms-subtask-title"
                  onClick={(e) => isPlainClick(e) && places.followed(to)}
                >
                  {name}
                </Link>
              ) : (
                <span className="ms-subtask-title">{name}</span>
              )}
              <div className="ms-subtask-facts">
                {card.title && !(card.ask && card.ask.text === asked) && (
                  <span className="ms-subtask-says" data-status={card.status}>
                    {lineOf(card, Date.now(), true)}
                  </span>
                )}
                <SpaceTag space={card.space} to={places.tasksOf(card)} />
                <DoneBy card={card} places={places} />
              </div>
            </TreeKeys>
            {card.subtasks && open && <Subtasks cards={card.subtasks} places={places} asked={asked} tree={tree} />}
          </li>
        );
      })}
    </ul>
  );
}
