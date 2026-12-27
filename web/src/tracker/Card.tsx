import type { TrackerCard } from "@meatspace/shared";
import { type MouseEvent, type ReactNode, useState } from "react";
import { Link } from "../Link";
import type { Route } from "../route";
import { Glyph } from "../ui/Icon";
import { Menu, type MenuItem, openMenuAt } from "../ui/Menu";
import { spaceColorStyle } from "../ui/SpaceColorField";
import { countOf, lineOf, nameOf, subtasksOf } from "./cardText";
import { StatusMark } from "./StatusMark";

/** Where a card leads: the chat of the space that's doing it, and its space's own cards. */
export type Places = {
  chatOf: (card: TrackerCard) => Route | undefined;
  chatIn: (space: string) => Route | undefined;
  tasksOf: (card: TrackerCard) => Route | undefined;
  /** Its chat is opened. */
  onChat: (to: Route) => void;
};

type CardProps = {
  card: TrackerCard;
  places: Places;
  here: boolean;
  menu?: MenuItem[] | undefined;
};

/**
 * A card on the tracker, as small as it gets: what the user asked for, and under it one line with how it stands, its
 * space's name in its color, its subtasks and its menu. Tapping it opens the space that's doing it, where all that
 * was said is; the name opens that space's own cards. On that very view (`here`) the name is left out.
 */
export function Card({ card, places, here, menu = [] }: CardProps) {
  const { subtasks, status, ask, starts, by } = card;
  const [open, setOpen] = useState(false);
  // What's asked has a line of its own. A card with no title has it as that, and Queued says the agent will get to it.
  const says = card.title && !ask && starts?.on !== "agent_free";
  return (
    <li className="ms-card" data-end={card.end}>
      <Title card={card} places={places} />
      {card.title && ask && <span className="ms-card-says">{lineOf(card)}</span>}
      <div className="ms-card-foot">
        {(says || !here || by || subtasks) && (
          <div className="ms-card-facts">
            {says && (
              <span className="ms-card-line" data-status={status}>
                {/* What waits to start has no mark: its column says it. */}
                {(status === "running" || status === "open" || status === "done") && (
                  <StatusMark status={status} end={card.end} />
                )}
                <span>{lineOf(card)}</span>
              </span>
            )}
            {!here && <SpaceTag space={card.space} to={places.tasksOf(card)} />}
            <DoneBy card={card} places={places} />
            {subtasks && (
              <button
                type="button"
                className="ghost ms-card-more"
                aria-label={subtasksOf(card, subtasks)}
                title={subtasksOf(card, subtasks)}
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                <Glyph name={open ? "down" : "right"} />
                {countOf(card, subtasks)}
              </button>
            )}
          </div>
        )}
        {menu.length > 0 && (
          <div className="ms-card-actions">
            <Menu label="More" items={menu} />
          </div>
        )}
      </div>
      {open && subtasks && <Subtasks cards={subtasks} places={places} />}
    </li>
  );
}

/**
 * A card on the board dropped down over a tab: its mark and title, who's doing it when that's not its own space, its
 * subtasks and its menu. A right click or a long press opens the menu too.
 */
export function CompactCard({ card, places, menu = [] }: Omit<CardProps, "here">) {
  const { subtasks, status } = card;
  const [open, setOpen] = useState(false);
  const openMenu = (e: MouseEvent<HTMLLIElement>) => {
    // A subtask isn't the card the menu is about.
    if ((e.target as Element).closest(".ms-subtasks")) return;
    const more = e.currentTarget.querySelector<HTMLButtonElement>(":scope > [aria-haspopup=menu]");
    if (!more) return;
    e.preventDefault();
    openMenuAt(more, e);
  };
  return (
    <li className="ms-compact-card" data-end={card.end} onContextMenu={openMenu}>
      <Title card={card} places={places} mark={<StatusMark status={status} end={card.end} />} />
      <DoneBy card={card} places={places} />
      {subtasks && (
        <button
          type="button"
          className="ghost ms-card-more"
          aria-label={subtasksOf(card, subtasks)}
          title={subtasksOf(card, subtasks)}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Glyph name={open ? "down" : "right"} />
          {countOf(card, subtasks)}
        </button>
      )}
      {menu.length > 0 && <Menu label="More" items={menu} />}
      {open && subtasks && <Subtasks cards={subtasks} places={places} />}
    </li>
  );
}

/** The spaces doing it, when its own isn't the only one; each name opens that one's chat. */
function DoneBy({ card: { by }, places }: { card: TrackerCard; places: Places }) {
  return by?.map((space) => (
    <span key={space.id} className="ms-card-by">
      in <SpaceTag space={space} to={places.chatIn(space.id)} onOpen={places.onChat} />
    </span>
  ));
}

function Title({
  card,
  places,
  mark,
}: {
  card: TrackerCard;
  places: Places;
  /** Leads its first line. */
  mark?: ReactNode;
}) {
  const to = places.chatOf(card);
  const title = nameOf(card);
  // A card with no title has what's asked there instead.
  const className = card.title ? "ms-card-title" : "ms-card-title ms-card-asks";
  // The dropped-down board has no line for how it stands, so pointing at it says so.
  const hint = mark && card.title ? `${title}\n${lineOf(card)}` : title;
  return to ? (
    <Link to={to} keepNav className={className} title={hint} onClick={() => places.onChat(to)}>
      {mark}
      {title}
    </Link>
  ) : (
    <span className={className} title={hint}>
      {mark}
      {title}
    </span>
  );
}

function Subtasks({ cards, places }: { cards: TrackerCard[]; places: Places }) {
  return (
    <ul className="ms-subtasks">
      {cards.map((card) => (
        <li key={card.key}>
          <div className="ms-subtask">
            <StatusMark status={card.status} end={card.end} />
            <Title card={card} places={places} />
            <div className="ms-card-foot">
              <span className="ms-card-says" data-status={card.status}>
                {lineOf(card)}
              </span>
              <SpaceTag space={card.space} to={places.tasksOf(card)} />
            </div>
          </div>
          {card.subtasks && <Subtasks cards={card.subtasks} places={places} />}
        </li>
      ))}
    </ul>
  );
}

/** A space's name on its color; it opens `to`, if there's anything to open. */
function SpaceTag({
  space,
  to,
  onOpen,
}: {
  space: Pick<TrackerCard["space"], "name" | "color">;
  to: Route | undefined;
  onOpen?: (to: Route) => void;
}) {
  const { name, color } = space;
  const tag = { className: color ? "ms-tag colored" : "ms-tag", style: spaceColorStyle(color), title: name };
  return to ? (
    <Link to={to} keepNav onClick={() => onOpen?.(to)} {...tag}>
      {name}
    </Link>
  ) : (
    <span {...tag}>{name}</span>
  );
}
