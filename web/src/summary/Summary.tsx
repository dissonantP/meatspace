import { SpaceSummary, type SummaryText } from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { api, errorText, postJson } from "../api";
import { Markdown } from "../ui/Markdown";
import { StateIndicator } from "../ui/State";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import "./summary.css";
import { when } from "../ui/time";

type Loaded = { summary: SpaceSummary } | { error: string } | undefined;

/**
 * A space's Summary tab: what happened in it and its subspaces since you last looked. Opening it
 * moves the space's bookmark to what it shows, so the next look has only what's new since, under
 * the summary you saw last. The space's description goes above it.
 */
export function Summary({ spaceId }: { spaceId: string }) {
  const url = `/api/spaces/${encodeURIComponent(spaceId)}/summary`;
  const [loaded, setLoaded] = useState<Loaded>();
  const load = useCallback(
    async (live: () => boolean = () => true) => {
      setLoaded(undefined);
      const get = async (query = "") => SpaceSummary.parse(await (await api(url + query)).json());
      let summary: SpaceSummary;
      try {
        summary = await get("?wait=false");
        if (summary.updating) {
          if (live()) setLoaded({ summary });
          summary = await get();
        }
      } catch (e) {
        if (live()) setLoaded({ error: errorText(e) });
        return;
      }
      if (!live()) return;
      setLoaded({ summary });
      // A summary that failed isn't seen. If moving the bookmark fails, the next look shows this again.
      if (!summary.error) await postJson(`${url}/seen`, { cursor: summary.cursor }).catch(() => undefined);
    },
    [url],
  );
  useEffect(() => {
    let live = true;
    void load(() => live);
    return () => {
      live = false;
    };
  }, [load]);

  const retry = () => void load();
  if (!loaded) return <LoadingState label="Writing the summary…" />;
  if ("error" in loaded) return <ErrorState message={`Couldn’t load the summary: ${loaded.error}`} onRetry={retry} />;
  const { since, summary, last, error, description, updating } = loaded.summary;
  return (
    <>
      {description && (
        <section className="ms-summary-description" aria-label="What it's for">
          <header>What it’s for</header>
          <p>{description}</p>
        </section>
      )}
      {updating ? (
        last ? (
          <Text summary={last} updating />
        ) : (
          <LoadingState label="Writing the summary…" />
        )
      ) : error ? (
        <ErrorState message={`Couldn’t write the summary: ${error}`} onRetry={retry} />
      ) : summary ? (
        <Text summary={summary} />
      ) : (
        <>
          <EmptyState label={since ? `Nothing new since ${when(since)}` : "Nothing new"} />
          {last && <Text summary={last} />}
        </>
      )}
    </>
  );
}

/** A summary: what it covers and when it was written, and whether a new one is on its way, over its text. */
function Text({ summary: { since, at, text }, updating }: { summary: SummaryText; updating?: boolean }) {
  return (
    <article className="ms-summary">
      <header className="ms-summary-head">
        {since ? `Since ${when(since)}` : "Everything so far"}, written <time dateTime={at}>{when(at)}</time>
        {updating && <StateIndicator state="working" label="updating" />}
      </header>
      <Markdown text={text} />
    </article>
  );
}
