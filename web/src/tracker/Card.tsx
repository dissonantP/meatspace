import type { TrackerCard } from "@meatspace/shared";
import { Link } from "../Link";
import type { Route } from "../route";
import { Glyph, IconButton } from "../ui/Icon";
import { Menu, type MenuItem } from "../ui/Menu";
import { spaceColorStyle } from "../ui/SpaceColorField";
import { StateIndicator } from "../ui/State";
import { lineOf, nameOf } from "./cardText";

/** How a card stands, as a mark before its line; a blocked or queued one's fill or outline says it. */
function Mark({ card }: { card: TrackerCard }) {
  if (card.ask || card.starts) return null;
  return (
    <span className="ms-card-mark">
      {card.doneAt ? (
        <Glyph name={card.end ? "slash" : "check"} />
      ) : card.running ? (
        <StateIndicator state="working" dot />
      ) : (
        <span className="ms-card-stall" />
      )}
    </span>
  );
}

/**
 * A card on the tracker: what the user asked for, how it stands, and its space's name in its color. Tapping it opens
 * the space (`to`); the name opens that space's own cards (`tasks`). On that very view (`here`) the name is left out.
 */
export function Card({
  card,
  to,
  tasks,
  here,
  menu,
  onFeedback,
}: {
  card: TrackerCard;
  to?: Route | undefined;
  tasks?: Route | undefined;
  here: boolean;
  menu?: MenuItem[] | undefined;
  /** Writes to its space about it. */
  onFeedback?: (() => void) | undefined;
}) {
  const line = lineOf(card);
  const title = nameOf(card);
  const { name, color } = card.space;
  const tag = { className: color ? "ms-tag colored" : "ms-tag", style: spaceColorStyle(color), title: name };
  return (
    <li className="ms-card" data-end={card.end}>
      {to ? (
        <Link to={to} keepNav className="ms-card-title">
          {title}
        </Link>
      ) : (
        <span className="ms-card-title">{title}</span>
      )}
      {card.title && (
        <span className="ms-card-line">
          <Mark card={card} />
          <span>{line}</span>
        </span>
      )}
      {!here && (
        <span className="ms-card-foot">
          {tasks ? (
            <Link to={tasks} keepNav {...tag}>
              {name}
            </Link>
          ) : (
            <span {...tag}>{name}</span>
          )}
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
