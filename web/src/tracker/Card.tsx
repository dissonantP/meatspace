import type { TrackerCard } from "@meatspace/shared";
import { Link } from "../Link";
import { isPlainClick, type Route } from "../route";
import { MachineChip } from "../spaces/MachineMark";
import { spaceColorStyle } from "../ui/SpaceColorField";
import { countOf, lineOf, nameOf, subtasksOf } from "./cardText";
import { StatusMark } from "./StatusMark";
import type { ShownSpace } from "./where";
import "../spaces/machine.css";

/** Where a card leads: the chat of the space that's doing it, and its space's own cards. */
export type Places = {
  chatOf: (card: TrackerCard) => Route | undefined;
  chatIn: (space: string) => Route | undefined;
  tasksOf: (card: TrackerCard) => Route | undefined;
  /** Told of one that's gone to: a linked space's chat is at its address, which switches no tab there. */
  followed: (to: Route) => void;
};

type CardProps = {
  card: TrackerCard;
  places: Places;
  here: boolean;
  /** Shows the card's details. */
  onOpen: () => void;
};

/**
 * A card on the tracker, as small as it gets: what the user asked for, and under it one line with how it stands, its
 * space's name in its color and how many of its subtasks are done. Tapping it shows its details (TaskDetails); the
 * name opens that space's own cards. On that very view (`here`) the name is left out.
 */
export function Card({ card, places, here, onOpen }: CardProps) {
  const { subtasks, status, ask, starts, by } = card;
  // What's asked has a line of its own. A card with no title has it as that, and Queued says the agent will get to it.
  const says = card.title && !ask && starts?.on !== "agent_free";
  return (
    <li className="ms-card" data-end={card.end}>
      {/* A card with no title has what's asked there instead. */}
      <button
        type="button"
        className={card.title ? "ghost ms-card-title" : "ghost ms-card-title ms-card-asks"}
        aria-haspopup="dialog"
        onClick={onOpen}
      >
        {nameOf(card)}
      </button>
      {card.title && ask && <span className="ms-card-says">{lineOf(card)}</span>}
      {(says || !here || by || subtasks) && (
        <div className="ms-card-facts">
          {says && (
            <span className="ms-card-line" data-status={status}>
              {/* What waits to start has no mark: its column says it. */}
              {(status === "running" || status === "done") && <StatusMark status={status} end={card.end} />}
              <span>{lineOf(card)}</span>
            </span>
          )}
          {!here && <SpaceTag space={card.space} to={places.tasksOf(card)} />}
          <DoneBy card={card} places={places} />
          <Count card={card} />
        </div>
      )}
    </li>
  );
}

/**
 * A card on the board dropped down over a tab: its mark and title, who's doing it when that's not its own space, and
 * how many of its subtasks are done. Tapping it shows its details.
 */
export function CompactCard({ card, places, onOpen }: Omit<CardProps, "here">) {
  return (
    <li className="ms-compact-card" data-end={card.end}>
      <button
        type="button"
        className="ghost ms-card-title"
        aria-haspopup="dialog"
        title={card.title ? `${card.title}\n${lineOf(card)}` : nameOf(card)}
        onClick={onOpen}
      >
        <StatusMark status={card.status} end={card.end} />
        {nameOf(card)}
      </button>
      <DoneBy card={card} places={places} />
      <Count card={card} />
    </li>
  );
}

/** How many of its subtasks are done: `2/4`. */
function Count({ card }: { card: TrackerCard }) {
  const { subtasks } = card;
  if (!subtasks) return null;
  const said = subtasksOf(card, subtasks);
  return (
    <span>
      <span aria-hidden="true">{countOf(card, subtasks)}</span>
      <span className="sr-only">{said}</span>
    </span>
  );
}

/** The spaces doing it, when its own isn't the only one; each name opens that one's chat. */
export function DoneBy({ card: { by, on }, places }: { card: TrackerCard; places: Places }) {
  return (
    <>
      {/* A part handed to a linked Meatspace: how it stands is what was last heard from there. */}
      {on && (
        <span className="ms-card-by">
          on <MachineChip space={{ host: on }} />
        </span>
      )}
      {by?.map((space) => (
        <span key={space.id} className="ms-card-by">
          in <SpaceTag space={space} to={places.chatIn(space.id)} onFollow={places.followed} />
        </span>
      ))}
    </>
  );
}

/** A space's name on its color; it opens `to`, if there's anything to open. */
export function SpaceTag({
  space,
  to,
  onFollow,
}: {
  space: Pick<ShownSpace, "name" | "color" | "on">;
  to: Route | undefined;
  onFollow?: (to: Route) => void;
}) {
  const { name, color, on } = space;
  const tag = { className: color ? "ms-tag colored" : "ms-tag", style: spaceColorStyle(color), title: name };
  const named = to ? (
    <Link to={to} keepNav {...tag} onClick={(e) => isPlainClick(e) && onFollow?.(to)}>
      {name}
    </Link>
  ) : (
    <span {...tag}>{name}</span>
  );
  // Which Meatspace it's on, by your name for the link: apart from the space's name, which is the other side's words.
  return on ? (
    <span className="ms-tag-on">
      <MachineChip space={{ host: on }} />
      {named}
    </span>
  ) : (
    named
  );
}
