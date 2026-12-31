import { TrackerBoard, type TrackerCard } from "@meatspace/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLinked } from "../linked/linked";
import { useOperatedSpaces } from "../linked/operatedSpaces";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { usePolled } from "../usePolled";
import { CardDialog, type Changing } from "./CardDialog";
import { linkBoardUrl, linkedBoard } from "./where";

const parse = (body: unknown) => TrackerBoard.parse(body);

export type LinkedRead = {
  name: string;
  board: TrackerBoard | undefined;
  error: string | undefined;
  refresh: () => Promise<unknown>;
};
type OnRead = (link: string, read: LinkedRead | undefined) => void;

/** Reads one linked Meatspace's tasks, again every `everyMs`, and tells what it read. */
function LinkedBoard({
  link,
  name,
  older,
  everyMs,
  onRead,
}: {
  link: string;
  name: string;
  older: boolean;
  everyMs: number;
  onRead: OnRead;
}) {
  const { value, error, refresh } = usePolled(linkBoardUrl(link, older), parse, everyMs);
  const board = useMemo(() => value && linkedBoard(link, value, name), [value, link, name]);
  useEffect(() => onRead(link, { name, board, error, refresh }), [link, name, board, error, refresh, onRead]);
  useEffect(() => () => onRead(link, undefined), [link, onRead]);
  return null;
}

/** The linked Meatspaces whose tasks are shown among this one's: those that let it operate their spaces. */
function LinkedBoards({ older, everyMs, onRead }: { older: boolean; everyMs: number; onRead: OnRead }) {
  const links = useLinked().value?.filter((l) => l.on && l.operate);
  return links?.map((l) => (
    <LinkedBoard key={l.id} link={l.id} name={l.name} older={older} everyMs={everyMs} onRead={onRead} />
  ));
}

/**
 * The linked Meatspaces' tasks, for the board of all spaces (`all`): what was read of each, why one couldn't be, and
 * `reader`, which the board renders for them to be read.
 */
export function useLinkedBoards(all: boolean, older: boolean, everyMs: number) {
  const [reads, setReads] = useState<ReadonlyMap<string, LinkedRead>>(new Map());
  const onRead = useCallback<OnRead>((link, read) => {
    setReads((now) => {
      const next = new Map(now);
      if (read) next.set(link, read);
      else next.delete(link);
      return next;
    });
  }, []);
  const boards = useMemo(() => [...reads.values()].flatMap((r) => r.board ?? []), [reads]);
  const errors = [...reads].flatMap(([link, { name, error }]) =>
    error ? [{ link, message: error.includes(name) ? error : `${name}: ${error}` }] : [],
  );
  const cuts = [...reads].flatMap(([link, { name, board }]) => (board?.cut ? [{ link, name }] : []));
  // Of one link, or of all of them.
  const refresh = (link?: string) =>
    Promise.all([...reads].filter(([id]) => link === undefined || id === link).map(([, r]) => r.refresh()));
  const reader = all && <LinkedBoards older={older} everyMs={everyMs} onRead={onRead} />;
  return { boards, errors, cuts, refresh, reader };
}

/**
 * The dialog for a linked card shown among this Meatspace's own: what's changed of it is offered from that one's spaces.
 */
export function LinkedCardDialog({
  link,
  ...props
}: Changing & { link: string; there: string; onDone: () => Promise<unknown>; onClose: () => void }) {
  const { view, error } = useOperatedSpaces(link);
  if (view) return <CardDialog {...props} spaces={view} />;
  return error ? <ErrorState message={error} onDismiss={props.onClose} /> : <LoadingState />;
}

/** The space of `card` as it's known among this Meatspace's own, if it's a linked one's. */
export const linkNameOf = (card: TrackerCard) => (card.space as { on?: string }).on;
