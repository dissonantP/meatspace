import { type ActivityEvent, ActivityPage } from "@meatspace/shared";
import { useCallback, useState } from "react";
import { api, errorText } from "../../api";

/** The activity log's merged feed across sessions, fetched page by page from its cursor. */
export function Activity() {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [next, setNext] = useState(0);
  const [error, setError] = useState<string>();

  const more = useCallback(() => {
    setError(undefined);
    api(`/api/activity?after=${next}`)
      .then((res) => res.json())
      .then((body) => {
        const page = ActivityPage.parse(body);
        setEvents((old) => [...old, ...page.events]);
        setNext(page.next);
      })
      .catch((e) => setError(errorText(e)));
  }, [next]);

  return (
    <section>
      <h2>Activity log</h2>
      <button type="button" onClick={more}>
        {next ? "Load newer" : "Load"}
      </button>
      {error && <p role="alert">{error}</p>}
      <ol className="feed">
        {events.map(({ v: _, pos: __, sessionId, seq, ts, type, ...payload }) => (
          <li key={`${sessionId}:${seq}`}>
            {ts} <code>{sessionId.slice(0, 8)}</code> #{seq} <b>{type}</b> {JSON.stringify(payload)}
          </li>
        ))}
      </ol>
    </section>
  );
}
