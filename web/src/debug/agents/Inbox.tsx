import { type InboxEntry, InboxEntryList } from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../../api";

/** A session's inbox: entries delivered to it and still waiting, oldest first. */
export function Inbox({ id }: { id: string }) {
  const [entries, setEntries] = useState<InboxEntry[]>([]);
  const [error, setError] = useState<string>();
  const refresh = useCallback(async () => {
    try {
      setEntries(InboxEntryList.parse(await (await api(`/api/agents/sessions/${id}/inbox`)).json()));
      setError(undefined);
    } catch (e) {
      setError(errorText(e));
    }
  }, [id]);
  useEffect(() => void refresh(), [refresh]);

  return (
    <div>
      <h4>
        Inbox{" "}
        <button type="button" onClick={() => void refresh()}>
          Refresh
        </button>
      </h4>
      {error && <p role="alert">{error}</p>}
      {entries.length ? (
        <ul>
          {entries.map((e) => (
            <li key={e.id}>
              {e.kind} from {e.from ?? "Meatspace"}
              {e.about && <> about {e.about}</>} · {e.deliveredAt ? `delivered ${e.deliveredAt}` : "waiting"}
              <pre>{e.text}</pre>
            </li>
          ))}
        </ul>
      ) : (
        <p>Empty.</p>
      )}
    </div>
  );
}
