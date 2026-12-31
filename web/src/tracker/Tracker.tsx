import type { TrackerCard } from "@meatspace/shared";
import { linkedId } from "@meatspace/shared";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { errorText, postJson } from "../api";
import { Link } from "../Link";
import { linkedParts, ownId } from "../linked/address";
import { usePaneZoom } from "../paneZoom";
import type { Route } from "../route";
import type { Spaces } from "../spaces/spaces";
import { getTask } from "../tasks/tasks";
import { IconButton } from "../ui/Icon";
import type { MenuItem } from "../ui/Menu";
import { RenameDialog } from "../ui/RenameDialog";
import { spaceColorStyle } from "../ui/SpaceColorField";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { Card, CompactCard, type Places } from "./Card";
import { CardDialog, type Changing } from "./CardDialog";
import { CompactBoard } from "./CompactBoard";
import { cardMenu } from "./cardMenu";
import { COLUMNS } from "./columns";
import { LinkedCardDialog, linkNameOf, useLinkedBoards } from "./LinkedBoards";
import { cardIn, useBoard } from "./lastBoard";
import { mergeBoards } from "./mergeBoards";
import { TaskDetails } from "./TaskDetails";
import { requestsUrl } from "./where";
import "./tracker.css";

const POLL_MS = 5_000;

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
  compact,
  chatShown,
  there,
  onOwnChat,
  unreachable,
}: {
  spaces: Spaces;
  space: string | undefined;
  /** Small cards with all columns on screen, for the board dropped down over a tab. */
  compact?: boolean;
  /** The space's own chat is open under it, so nothing leads there. */
  chatShown?: boolean;
  /** The linked Meatspace's name, if the space is one of its. */
  there?: string;
  /** Opens the space's own chat where no address leads to it: a linked one's tabs aren't in the URL. */
  onOwnChat?: () => void;
  /** The linked Meatspace can't be reached, which what's around the board says. */
  unreachable?: boolean;
}) {
  const [older, setOlder] = useState(false);
  const own = useBoard(space, older, POLL_MS);
  const { isLast, error } = own;
  // The board of all spaces has the linked Meatspaces' tasks too.
  const linked = useLinkedBoards(!space, older, POLL_MS);
  const board = useMemo(() => own.board && mergeBoards(own.board, linked.boards), [own.board, linked.boards]);
  /** Reads again, waiting only for the board `card` is on: another Meatspace may take long to answer. */
  const refresh = async (card?: TrackerCard) => {
    const link = space ? undefined : card && linkedParts(card.space.id)?.link;
    if (link !== undefined) {
      void own.refresh();
      await linked.refresh(link);
      return;
    }
    void linked.refresh();
    const now = await own.refresh();
    return now && mergeBoards(now, linked.boards);
  };
  const [failed, setFailed] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<Changing>();
  /** The key of the card whose details are open. */
  const [opened, setOpened] = useState<string>();
  const content = usePaneZoom("content");

  // Where the columns don't all fit, it starts at the first one with cards: again once the server answers, if that's another.
  const filled = useRef<HTMLElement>(null);
  const startedAt = useRef<string>(undefined);
  // Once the user has had a hand on it, it stays where they have it, unless it was still the last one.
  const touched = useRef(false);
  const touch = () => {
    if (!isLast) touched.current = true;
  };
  const firstFilled = board && COLUMNS.find(({ list }) => board[list].length)?.list;
  const loaded = !!board;
  // A linked Meatspace's cards come after this one's: it starts again with them.
  const arrived = linked.boards.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: what fills or empties later doesn't move it.
  useLayoutEffect(() => {
    if (!loaded || touched.current || firstFilled === startedAt.current) return;
    startedAt.current = firstFilled;
    filled.current?.scrollIntoView({ block: "nearest", inline: "start" });
  }, [loaded, isLast, arrived]);

  /** Does something whose failure shows above the board. */
  const act = async (card: TrackerCard, what: () => Promise<unknown>) => {
    setFailed(undefined);
    try {
      await what();
    } catch (e) {
      setFailed(errorText(e));
    }
    await refresh(card);
  };
  const edit = (shown: TrackerCard) =>
    void act(shown, async () => {
      let card: TrackerCard | undefined = shown;
      // Only own ones are kept from last time.
      if (isLast && (space || !linkedParts(shown.space.id))) {
        // Its text may have changed since. A board that can't be read says so itself.
        const now = await refresh();
        if (!now) return;
        card = cardIn(now, shown.key);
        if (!card) throw new Error("This card is gone.");
      }
      setChanging({ card, what: "edit", ...(card.schedule && { schedule: await getTask(card.schedule) }) });
    });
  /** A crashed agent takes no messages until it's restarted, in its chat. */
  const canTell = ({ space, ask }: TrackerCard) => !space.gone && ask?.kind !== "crash";
  /** Where the user is needed, else whoever's doing it, else its own space. */
  const doingOf = ({ status, opens, by, space }: TrackerCard) =>
    (status === "blocked" || status === "sleeping" ? opens : (by?.[0]?.id ?? opens)) ?? space.id;
  const actionsOf = (card: TrackerCard): MenuItem[] => [
    ...(canTell(card)
      ? [{ label: "Feedback", icon: "chat" as const, onSelect: () => setChanging({ card, what: "feedback" }) }]
      : []),
    ...(cardMenu(card, {
      act: (what) => void act(card, what),
      onEdit: () => edit(card),
      onRemove: () => setChanging({ card, what: "remove" }),
    }) ?? []),
  ];
  const places: Places = {
    chatOf: (card) => {
      const to = doingOf(card);
      return card.space.gone && to === card.space.id ? undefined : places.chatIn(to);
    },
    chatIn: (to) => {
      const linked = linkedParts(to);
      // A linked one's board only names spaces its link shows.
      if ((!linked && !spaces.space(to)) || (chatShown && to === space)) return undefined;
      return linked ? { view: "linked", ...linked } : { view: "space", space: to, tab: "chat" };
    },
    // A linked Meatspace's space has its tasks on its own tab: none leads there from that tab's own board.
    tasksOf: ({ space: { id, gone } }) => {
      if (gone) return undefined;
      const linked = linkedParts(id);
      if (!linked) return { view: "tracker", space: id };
      return id === space ? undefined : { view: "linked", ...linked, tasks: true };
    },
    followed: (to) => {
      if (to.view === "linked" && linkedId(to.link, to.space) === space) onOwnChat?.();
    },
  };

  // Said once.
  const readError = unreachable ? undefined : error;
  if (!board) {
    if (readError) return <ErrorState message={readError} onRetry={() => void refresh()} />;
    return unreachable ? null : <LoadingState />;
  }
  const details = opened ? cardIn(board, opened) : undefined;
  // One that left the board doesn't open again by itself if it comes back.
  if (opened && !details) setOpened(undefined);
  const close = () => {
    setOpened(undefined);
    setFailed(undefined);
  };
  const cardOf = (card: TrackerCard) => {
    const Shown = compact ? CompactCard : Card;
    return (
      <Shown
        key={card.key}
        card={card}
        places={places}
        here={card.space.id === space}
        onOpen={() => {
          setFailed(undefined);
          setOpened(card.key);
        }}
      />
    );
  };
  // Of a linked card among own ones, whose spaces aren't among this one's.
  const over = changing && linkNameOf(changing.card);
  const linkOf = changing && linkedParts(changing.card.space.id)?.link;
  const changedOn = over && linkOf ? { link: linkOf, there: over } : undefined;
  const showOlder = board.older && !older ? () => setOlder(true) : undefined;
  return (
    <div className="ms-tracker-body ms-pane" {...content}>
      {isLast && readError && <ErrorState message={readError} onRetry={() => void refresh()} />}
      {linked.errors.map((e) => (
        <ErrorState key={e.link} message={e.message} onRetry={() => void linked.refresh(e.link)} />
      ))}
      {linked.cuts.map(({ link, name }) => (
        <p key={link} className="ms-board-cut">
          {name} has more tasks than are shown here: its spaces' Tasks tabs have them all.
        </p>
      ))}
      {failed && !details && <ErrorState message={failed} onDismiss={() => setFailed(undefined)} />}
      {linked.reader}
      {compact ? (
        <CompactBoard
          board={board}
          card={cardOf}
          onAdd={space ? () => setAdding(true) : undefined}
          onOlder={showOlder}
          older={!!older}
        />
      ) : (
        // biome-ignore lint/a11y/noStaticElementInteractions: it only notices the user's hand on it, and does nothing.
        <div className="ms-board" onPointerDown={touch} onWheel={touch} onTouchStart={touch} onKeyDown={touch}>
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
                {list === "queued" && space && (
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
            await postJson(requestsUrl(space), { space: ownId(space), title });
            await refresh();
          }}
          onClose={() => setAdding(false)}
        />
      )}
      {details && (
        <TaskDetails
          card={details}
          places={places}
          actions={actionsOf(details)}
          error={failed}
          onDismiss={() => setFailed(undefined)}
          onClose={close}
        />
      )}
      {changing && changedOn && (
        <LinkedCardDialog
          {...changing}
          {...changedOn}
          onDone={() => refresh(changing.card)}
          onClose={() => setChanging(undefined)}
        />
      )}
      {changing && !changedOn && (
        <CardDialog
          {...changing}
          spaces={spaces}
          there={there}
          onDone={() => refresh(changing.card)}
          onClose={() => setChanging(undefined)}
        />
      )}
    </div>
  );
}
