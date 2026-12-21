import { markSeen, type Spaces } from "../spaces/spaces";
import { Count } from "../ui/Count";
import type { NavFilter } from "./filter";

/** Folders mode's filter: one toggle for spaces with activity (blocked, crashed or new updates), and a toggle per tag in use. */
export function FilterBar({
  data,
  filter,
  setFilter,
}: {
  data: Spaces;
  filter: NavFilter;
  setFilter: (f: NavFilter) => void;
}) {
  const waiting = data.whatsNew.length;
  const unseen = data.whatsNew.filter((s) => s.newUpdates);
  /** Every listed space's check at once; needs-you spaces too, since that only marks their updates viewed. */
  const clearAll = () => void Promise.all(unseen.map((s) => markSeen(s.id).catch(() => {}))).then(data.refresh);
  const toggleTag = (tag: string) =>
    setFilter({
      ...filter,
      tags: filter.tags.includes(tag) ? filter.tags.filter((t) => t !== tag) : [...filter.tags, tag],
    });
  return (
    <fieldset className="ms-nav-filter" aria-label="Filter spaces">
      <button
        type="button"
        className="ghost"
        aria-pressed={filter.activity}
        onClick={() => setFilter({ ...filter, activity: !filter.activity })}
      >
        What's new
        {waiting > 0 && <Count n={waiting} />}
      </button>
      {filter.activity && unseen.length > 0 && (
        <button type="button" className="ghost" onClick={clearAll}>
          Clear all
        </button>
      )}
      {data.tags.map((tag) => (
        <button
          key={tag}
          type="button"
          className="ghost"
          aria-pressed={filter.tags.includes(tag)}
          onClick={() => toggleTag(tag)}
        >
          {tag}
        </button>
      ))}
    </fieldset>
  );
}
