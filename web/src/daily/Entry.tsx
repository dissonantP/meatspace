import { type Day, DayEntry } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { api, patchJson } from "../api";
import { useAutosavedFile } from "../ui/autosave";
import { SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";

/** A past day: what the user did, `children` (the todos they finished), and apart from it what agents did. Both texts are corrected in place. */
export function Entry({ day, children }: { day: Day; children: ReactNode }) {
  const url = `/api/daily/days/${day}`;
  const { draft, setDraft, state, loadError, reload } = useAutosavedFile<DayEntry, DayEntry>({
    load: async () => DayEntry.parse(await (await api(url)).json()),
    save: async (entry) => {
      await patchJson(url, entry);
      return entry;
    },
    toDraft: (entry) => entry,
  });
  const [edited, setEdited] = useState<keyof DayEntry>();
  if (!draft) return loadError ? <ErrorState message={loadError} onRetry={reload} /> : <LoadingState />;
  const text = (part: keyof DayEntry, label: string) => (
    <>
      <header>
        <h2>{label}</h2>
        {edited === part && <SaveStatus state={state} />}
      </header>
      {draft[part] === undefined ? (
        <p>Not written yet</p>
      ) : (
        <textarea
          rows={1}
          aria-label={label}
          placeholder="Nothing"
          value={draft[part]}
          onChange={(e) => {
            setEdited(part);
            setDraft({ ...draft, [part]: e.currentTarget.value });
          }}
        />
      )}
    </>
  );
  return (
    <>
      <section>{text("you", "What you did")}</section>
      {children}
      <section className="ms-daily-agents">{text("agents", "What agents did")}</section>
    </>
  );
}
