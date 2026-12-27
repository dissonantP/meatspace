import { type TrackerCard, TrackerBoard as TrackerShape } from "@meatspace/shared";
import { useLayoutEffect, useRef, useState } from "react";
import { errorText, postJson } from "../api";
import { Link } from "../Link";
import { usePaneZoom } from "../paneZoom";
import { href, type Route } from "../route";
import type { Spaces } from "../spaces/spaces";
import { getTask } from "../tasks/tasks";
import { IconButton } from "../ui/Icon";
import { RenameDialog } from "../ui/RenameDialog";
import { spaceColorStyle } from "../ui/SpaceColorField";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { usePolled } from "../usePolled";
import { BoardLines } from "./BoardLines";
import { Card, type Places } from "./Card";
import { CardDialog, type Changing } from "./CardDialog";
import { cardMenu } from "./cardMenu";
import "./tracker.css";

const POLL_MS = 5_000;
const parse = (body: unknown) => TrackerShape.parse(body);

const COLUMNS = [
  { list: "blocked", label: "Blocked on you" },
  { list: "open", label: "Open" },
  { list: "queued", label: "Queued" },
  { list: "sleeping", label: "Sleeping" },
  { list: "done", label: "Done, last day" },
] as const;

/**
 * The tracker: what the user has asked for, across all spaces, as cards in columns by how each stands. With `space`,
 * that space's cards alone.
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
      {missing ? <ErrorState message="This space doesn't exist." /> : <Board key={id} spaces={spaces} space={id} />}
    </section>
  );
}

/** The cards in their columns: all spaces', or with `space` its own, which the user can add to. */
export function Board({
  spaces,
  space,
  onHere,
  lines,
  dense,
}: {
  spaces: Spaces;
  space: string | undefined;
  /** Its cards as one line each, in place of columns. */
  lines?: boolean;
  /** Its cards have one button, the menu, with Feedback in it. */
  dense?: boolean;
  /** A card was tapped that leads to what's already open, under the board. */
  onHere?: () => void;
}) {
  const [older, setOlder] = useState(false);
  const query = new URLSearchParams({ ...(space && { space }), ...(older && { older: "1" }) });
  const { value: board, error, refresh } = usePolled(`/api/requests?${query}`, parse, POLL_MS);
  const [failed, setFailed] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<Changing>();
  const content = usePaneZoom("content");

  // Where the columns don't all fit, it starts at the first one with cards.
  const filled = useRef<HTMLElement>(null);
  const loaded = !!board;
  useLayoutEffect(() => {
    if (loaded) filled.current?.scrollIntoView({ block: "nearest", inline: "start" });
  }, [loaded]);

  /** Does something whose failure shows above the board. */
  const act = async (what: () => Promise<unknown>) => {
    setFailed(undefined);
    try {
      await what();
    } catch (e) {
      setFailed(errorText(e));
    }
    await refresh();
  };
  const edit = (card: TrackerCard) =>
    void act(async () =>
      setChanging({ card, what: "edit", ...(card.schedule && { schedule: await getTask(card.schedule) }) }),
    );
  const menuOf = (card: TrackerCard) =>
    cardMenu(card, {
      act: (what) => void act(what),
      onEdit: () => edit(card),
      onRemove: () => setChanging({ card, what: "remove" }),
    });
  /** A crashed agent takes no messages until it's restarted, in its chat. */
  const canTell = ({ space, ask }: TrackerCard) => !space.gone && ask?.kind !== "crash";
  const places: Places = {
    chatOf: ({ opens, space }) => {
      const to = opens ?? space.id;
      return spaces.space(to) ? { view: "space", space: to, tab: "chat" } : undefined;
    },
    onChat: (to) => {
      if (href(to) === location.pathname) onHere?.();
    },
    tasksOf: ({ space: { id, gone } }) => (gone ? undefined : { view: "tracker", space: id }),
  };

  if (!board) return error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <LoadingState />;
  const cardOf = (card: TrackerCard) => {
    const feedback = canTell(card) ? () => setChanging({ card, what: "feedback" }) : undefined;
    let menu = menuOf(card);
    if (dense && feedback) menu = [{ label: "Feedback", icon: "chat", onSelect: feedback }, ...(menu ?? [])];
    return (
      <Card
        key={card.key}
        card={card}
        places={places}
        here={card.space.id === space}
        menu={menu}
        onFeedback={dense ? undefined : feedback}
      />
    );
  };
  const showOlder = board.older && !older ? () => setOlder(true) : undefined;
  const firstFilled = COLUMNS.find(({ list }) => board[list].length)?.list;
  return (
    <div className="ms-tracker-body ms-pane" {...content}>
      {failed && <ErrorState message={failed} onDismiss={() => setFailed(undefined)} />}
      {lines ? (
        <BoardLines board={board} card={cardOf} onAdd={space ? () => setAdding(true) : undefined} onOlder={showOlder} />
      ) : (
        <div className="ms-board">
          {COLUMNS.map(({ list, label }) => (
            <section
              key={list}
              ref={list === firstFilled ? filled : undefined}
              className="ms-board-col"
              data-list={list}
              aria-label={label}
            >
              <h2 className="ms-board-head">
                {list === "done" && older ? "Done" : label}
                <b>{board[list].length}</b>
                {list === "open" && space && (
                  <IconButton name="plus" label="Add task" className="ghost" onClick={() => setAdding(true)} />
                )}
              </h2>
              <ul>{board[list].map(cardOf)}</ul>
              {list === "done" && showOlder && (
                <button type="button" className="ghost ms-board-older" onClick={showOlder}>
                  Show older
                </button>
              )}
            </section>
          ))}
        </div>
      )}
      {adding && space && (
        <RenameDialog
          title="Add task"
          name=""
          action="Add"
          onRename={async (title) => {
            await postJson("/api/requests", { space, title });
            await refresh();
          }}
          onClose={() => setAdding(false)}
        />
      )}
      {changing && <CardDialog {...changing} spaces={spaces} onDone={refresh} onClose={() => setChanging(undefined)} />}
    </div>
  );
}
