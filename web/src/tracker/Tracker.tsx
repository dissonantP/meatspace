import { type TrackerCard, TrackerBoard as TrackerShape } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { errorText, patchJson } from "../api";
import { TaskList } from "../chat/TaskList";
import { Link } from "../Link";
import { usePaneZoom } from "../paneZoom";
import type { Route } from "../route";
import type { Spaces } from "../spaces/spaces";
import { getTask } from "../tasks/tasks";
import type { MenuItem } from "../ui/Menu";
import { spaceColorStyle } from "../ui/SpaceColorField";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { usePolled } from "../usePolled";
import { Card } from "./Card";
import { CardDialog, type Changing, requestUrl } from "./CardDialog";
import "./tracker.css";

const POLL_MS = 5_000;
const parse = (body: unknown) => TrackerShape.parse(body);

const COLUMNS = [
  { list: "blocked", label: "Blocked on you" },
  { list: "working", label: "Working on" },
  { list: "queued", label: "Queued" },
  { list: "done", label: "Done, last day" },
] as const;

/**
 * The tracker: what the user has asked for, across all spaces, as cards in columns by how each stands. With `space`,
 * that space's cards alone, under its agent's own task list.
 */
export function Tracker({
  spaces,
  space: id,
  routeTo,
}: {
  spaces: Spaces;
  space?: string;
  routeTo: (id: string) => Route;
}) {
  const space = spaces.space(id);
  const missing = !!id && !!spaces.spaces && !space;
  return (
    <section
      className={space?.color ? "ms-space ms-tracker colored" : "ms-space ms-tracker"}
      style={spaceColorStyle(space?.color)}
      aria-label="Tracker"
    >
      <header className="ms-space-titlebar">
        {id ? (
          <>
            <nav className="ms-crumbs" aria-label="All spaces">
              <Link to={{ view: "tracker" }} keepNav>
                Tracker
              </Link>
              <span className="ms-crumbs-sep">/</span>
            </nav>
            <h1 className="ms-space-title">
              {space ? (
                <Link to={routeTo(space.id)} className="ms-space-name">
                  {space.name}
                </Link>
              ) : (
                <span className="ms-space-name">{id}</span>
              )}
            </h1>
          </>
        ) : (
          <h1 className="ms-space-title">
            <span className="ms-space-name">Tracker</span>
          </h1>
        )}
      </header>
      {missing ? (
        <ErrorState message="This space doesn't exist." />
      ) : (
        <Board
          key={id}
          spaces={spaces}
          space={id}
          top={id && <TaskList spaceId={id} working={space?.state === "working"} adding={0} startsOpen />}
        />
      )}
    </section>
  );
}

/** The cards in their columns: all spaces', or with `space` its own. `top` goes over the columns and scrolls with them. */
export function Board({ spaces, space, top }: { spaces: Spaces; space: string | undefined; top?: ReactNode }) {
  const [older, setOlder] = useState(false);
  const query = new URLSearchParams({ ...(space && { space }), ...(older && { older: "1" }) });
  const { value: board, error, refresh } = usePolled(`/api/requests?${query}`, parse, POLL_MS);
  const [failed, setFailed] = useState<string>();
  const [changing, setChanging] = useState<Changing>();
  const content = usePaneZoom("content");

  /** Does something whose failure shows above the board. */
  const act = async (what: () => Promise<unknown>) => {
    setFailed(undefined);
    try {
      await what();
    } catch (e) {
      setFailed(errorText(e));
    }
  };
  const finish = (id: string, done: boolean) =>
    void act(() => patchJson(requestUrl(id), { done })).then(() => refresh());
  const edit = (card: TrackerCard) =>
    void act(async () =>
      setChanging({ card, what: "edit", ...(card.schedule && { schedule: await getTask(card.schedule) }) }),
    );
  const menuOf = (card: TrackerCard): MenuItem[] | undefined => {
    const { id, message, schedule, doneAt } = card;
    if (!id && !message && !schedule) return undefined;
    const done: MenuItem | undefined = id
      ? doneAt
        ? { label: "Reopen", icon: "reset", onSelect: () => finish(id, false) }
        : { label: "Finish", icon: "check", onSelect: () => finish(id, true) }
      : undefined;
    return [
      { label: "Edit", icon: "edit", onSelect: () => edit(card) },
      ...(done ? [done] : []),
      { label: "Remove", icon: "trash", danger: true, onSelect: () => setChanging({ card, what: "remove" }) },
    ];
  };
  /** A crashed agent takes no messages until it's restarted, in its chat. */
  const canTell = ({ space, ask }: TrackerCard) => !space.gone && ask?.kind !== "crash";
  /** Where a card leads: the chat of the space the user is needed in, or of its own; nowhere if that's gone. */
  const placeOf = (card: TrackerCard): Route | undefined => {
    const to = card.opens ?? card.space.id;
    return spaces.space(to) ? { view: "space", space: to, tab: "chat" } : undefined;
  };
  const tasksOf = ({ space: { id, gone } }: TrackerCard): Route | undefined =>
    gone ? undefined : { view: "tracker", space: id };

  if (!board) return error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <LoadingState />;
  return (
    <div className="ms-tracker-body ms-pane" {...content}>
      {failed && <ErrorState message={failed} onDismiss={() => setFailed(undefined)} />}
      {top}
      <div className="ms-board">
        {COLUMNS.map(({ list, label }) => (
          <section key={list} className="ms-board-col" data-list={list} aria-label={label}>
            <h2 className="ms-board-head">
              {list === "done" && older ? "Done" : label}
              <b>{board[list].length}</b>
            </h2>
            <ul>
              {board[list].map((card) => (
                <Card
                  key={card.key}
                  card={card}
                  to={placeOf(card)}
                  tasks={tasksOf(card)}
                  here={card.space.id === space}
                  menu={menuOf(card)}
                  onFeedback={canTell(card) ? () => setChanging({ card, what: "feedback" }) : undefined}
                />
              ))}
            </ul>
            {list === "done" && board.older && !older && (
              <button type="button" className="ghost ms-board-older" onClick={() => setOlder(true)}>
                Show older
              </button>
            )}
          </section>
        ))}
      </div>
      {changing && <CardDialog {...changing} spaces={spaces} onDone={refresh} onClose={() => setChanging(undefined)} />}
    </div>
  );
}
