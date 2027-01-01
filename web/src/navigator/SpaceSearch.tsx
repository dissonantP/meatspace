import type { LinkInfo } from "@meatspace/shared";
import { type KeyboardEvent, type RefObject, useMemo, useState } from "react";
import { LinkedMark } from "../linked/LinkedList";
import { keyLabel } from "../shortcuts/keys";
import { keysFor } from "../shortcuts/shortcuts";
import { useChangedShortcuts } from "../shortcuts/store";
import { MachineMark } from "../spaces/MachineMark";
import type { Space } from "../spaces/spaces";
import { Glyph } from "../ui/Icon";
import { NeedsYouMark } from "../ui/NeedsYouMark";
import { Row } from "../ui/Row";
import { StateIndicator } from "../ui/State";
import { EmptyState } from "../ui/StatePatterns";
import { type Match, matchSpaces } from "./search";

/**
 * The search over every space: its query, the matches and the one the arrows have picked. Enter opens the picked
 * match and Esc clears the search; opening a match clears it too. With `links`, their spaces are searched as well.
 */
export function useSpaceSearch(
  all: readonly Space[],
  onOpen: (s: Space) => void,
  links?: { shown: readonly LinkInfo[]; onOpen: (to: { link: string; space: string }) => void },
) {
  const [query, setQueryState] = useState("");
  const [picked, setPicked] = useState(0);
  const matches = useMemo(() => matchSpaces(all, query, links?.shown), [all, query, links?.shown]);
  // The spaces are read again every few seconds, so a match can go.
  const active = Math.min(picked, Math.max(matches.length - 1, 0));

  const setQuery = (q: string) => {
    setQueryState(q);
    setPicked(0);
  };
  const open = (m: Match) => {
    setQuery("");
    if (m.space) onOpen(m.space);
    else links?.onOpen({ link: m.linked.link.id, space: m.linked.id });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const n = matches.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (n) setPicked((active + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
    } else if (e.key === "Enter") {
      // Opening can raise a dialog, which this same press would then answer.
      e.preventDefault();
      const m = matches[active];
      if (m) open(m);
    } else if (e.key === "Escape") {
      setQuery("");
      e.currentTarget.blur();
    }
  };
  return { query, setQuery, matches, active, pick: setPicked, open, onKeyDown, searching: query.trim() !== "" };
}

export type SpaceSearchState = ReturnType<typeof useSpaceSearch>;

/** The search field, with its shortcut as a hint while it's empty. Its matches show in SearchResults. */
export function SearchField({
  search,
  inputRef,
  listId,
}: {
  search: SpaceSearchState;
  inputRef: RefObject<HTMLInputElement | null>;
  listId: string;
}) {
  const { query, setQuery, matches, active, onKeyDown, searching } = search;
  const [hint] = keysFor("jumpToSearch", useChangedShortcuts());
  return (
    <div className="ms-search">
      <Glyph name="search" />
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label="Jump to space"
        aria-keyshortcuts={keysFor("jumpToSearch").join(" ").replace("Mod", "Control")}
        aria-expanded={searching}
        aria-controls={listId}
        aria-activedescendant={searching && matches.length ? `${listId}-${active}` : undefined}
        placeholder="Jump to space…"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {hint && <kbd>{keyLabel(hint)}</kbd>}
    </div>
  );
}

/** The name with the matched part in bold. */
function Marked({ name, at, length }: { name: string; at: number; length: number }) {
  return (
    <>
      {name.slice(0, at)}
      <b>{name.slice(at, at + length)}</b>
      {name.slice(at + length)}
    </>
  );
}

function Marks({ space }: { space: Space }) {
  return (
    <>
      {space.needsYou ? (
        <NeedsYouMark />
      ) : (
        <span className="ms-icon">
          <StateIndicator state={space.state} dot />
        </span>
      )}
      <MachineMark space={space} />
    </>
  );
}

/**
 * The matches, each with its state and path, the picked one marked (the pointer picks too); the empty pattern when
 * none match.
 */
export function SearchResults({ search, listId }: { search: SpaceSearchState; listId: string }) {
  const { matches, active, open, query, pick } = search;
  const length = query.trim().length;
  if (!matches.length) return <EmptyState icon="search" label="No spaces match" />;
  return (
    <div id={listId} className="ms-search-results" role="listbox" aria-label="Matching spaces">
      {matches.map((m, i) => (
        <div
          key={m.key}
          id={`${listId}-${i}`}
          role="option"
          tabIndex={-1}
          aria-selected={i === active}
          title={m.name}
          onMouseMove={() => pick(i)}
        >
          <Row
            onOpen={() => open(m)}
            // Muted grey can't be read on the selection's fill.
            muted={m.linked && !m.linked.link.reachable && i !== active}
            icons={
              <>
                {/* Lined up with the list's rows, after their chevron slot. */}
                <span className="ms-icon" />
                {m.space ? (
                  <Marks space={m.space} />
                ) : (
                  <LinkedMark space={m.linked} reachable={m.linked.link.reachable} />
                )}
              </>
            }
          >
            <span className="ms-search-name">
              <Marked name={m.name} at={m.at} length={length} />
            </span>
            {m.path && <span className="ms-search-path">{m.path}</span>}
          </Row>
        </div>
      ))}
    </div>
  );
}
