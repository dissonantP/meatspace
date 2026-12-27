import type { TrackerCard } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { Link } from "../Link";
import type { Route } from "../route";
import { Glyph, IconButton } from "../ui/Icon";
import { Markdown } from "../ui/Markdown";
import { Menu, type MenuItem } from "../ui/Menu";
import { spaceColorStyle } from "../ui/SpaceColorField";
import { lineOf, nameOf, subtasksOf, wholeAsk } from "./cardText";
import { StatusMark } from "./StatusMark";

/** Where a card leads: its space's chat, or that of the space the user is needed in, and its space's own cards. */
export type Places = {
  chatOf: (card: TrackerCard) => Route | undefined;
  tasksOf: (card: TrackerCard) => Route | undefined;
  /** Its chat is opened. */
  onChat: (to: Route) => void;
};

/**
 * A card on the tracker: what the user asked for, how it stands, and its space's name in its color. Tapping it opens
 * the space; the name opens that space's own cards. On that very view (`here`) the name is left out. It opens to all
 * the agent said with what it asks, and to its subtasks, in whatever spaces they are.
 */
export function Card({
  card,
  places,
  here,
  menu,
  onFeedback,
}: {
  card: TrackerCard;
  places: Places;
  here: boolean;
  menu?: MenuItem[] | undefined;
  /** Writes to its space about it. */
  onFeedback?: (() => void) | undefined;
}) {
  const { subtasks, status } = card;
  const whole = wholeAsk(card);
  return (
    <li className="ms-card" data-end={card.end}>
      <Title card={card} places={places} />
      {card.title && (
        <span className="ms-card-line" data-status={status}>
          {/* What waits for the user or to start is said by the card itself. */}
          {(status === "running" || status === "open" || status === "done") && (
            <StatusMark status={status} end={card.end} />
          )}
          <span className="ms-card-says">{lineOf(card)}</span>
        </span>
      )}
      {whole && <AllSaid text={whole} />}
      {subtasks && (
        <More label={subtasksOf(card, subtasks)}>
          <Subtasks cards={subtasks} places={places} />
        </More>
      )}
      {!here && (
        <span className="ms-card-foot">
          <SpaceTag space={card.space} to={places.tasksOf(card)} />
        </span>
      )}
      {(menu || onFeedback) && (
        <div className="ms-card-actions">
          {onFeedback && <IconButton name="chat" label="Feedback" className="ghost" onClick={onFeedback} />}
          {menu && <Menu label="More" items={menu} />}
        </div>
      )}
    </li>
  );
}

function Title({ card, places }: { card: TrackerCard; places: Places }) {
  const to = places.chatOf(card);
  const title = nameOf(card);
  return to ? (
    <Link to={to} keepNav className="ms-card-title" onClick={() => places.onChat(to)}>
      {title}
    </Link>
  ) : (
    <span className="ms-card-title">{title}</span>
  );
}

const AllSaid = ({ text }: { text: string }) => (
  <More label="All it said">
    <Markdown text={text} className="ms-card-whole" />
  </More>
);

/** Something a card opens to. */
function More({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="ms-card-more">
      <button type="button" className="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Glyph name={open ? "down" : "right"} />
        {label}
      </button>
      {open && children}
    </div>
  );
}

function Subtasks({ cards, places }: { cards: TrackerCard[]; places: Places }) {
  return (
    <ul className="ms-subtasks">
      {cards.map((card) => {
        const whole = wholeAsk(card);
        return (
          <li key={card.key}>
            <div className="ms-subtask" data-status={card.status}>
              <StatusMark status={card.status} end={card.end} />
              <Title card={card} places={places} />
              <span className="ms-card-says">{lineOf(card)}</span>
              {whole && <AllSaid text={whole} />}
              <SpaceTag space={card.space} to={places.tasksOf(card)} />
            </div>
            {card.subtasks && <Subtasks cards={card.subtasks} places={places} />}
          </li>
        );
      })}
    </ul>
  );
}

/** A space's name on its color; it opens `to`, if there's anything to open. */
function SpaceTag({ space, to }: { space: Pick<TrackerCard["space"], "name" | "color">; to: Route | undefined }) {
  const { name, color } = space;
  const tag = { className: color ? "ms-tag colored" : "ms-tag", style: spaceColorStyle(color), title: name };
  return to ? (
    <Link to={to} keepNav {...tag}>
      {name}
    </Link>
  ) : (
    <span {...tag}>{name}</span>
  );
}
