import { BriefingText, briefingBody, PendingBriefing, splitBriefings } from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "../api";
import { linkedParts } from "../linked/address";
import { POLL_MS } from "../spaces/spaces";
import { Dialog } from "../ui/Dialog";
import { Glyph, IconButton } from "../ui/Icon";
import { Markdown } from "../ui/Markdown";
import { ErrorState, LoadingState } from "../ui/StatePatterns";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const briefingUrl = (spaceId: string) => `/api/spaces/${encodeURIComponent(spaceId)}/agent/briefing`;

/**
 * What the briefing on top of your next message to the space's agent would cover, kept fresh while
 * it's shown; null when none would go. `refresh` reads it again now, e.g. after a message is sent.
 */
export function usePendingBriefing(spaceId: string, agentId: string | undefined) {
  const [briefing, setBriefing] = useState<PendingBriefing | null>(null);
  const refresh = useCallback(async () => {
    // Over a link a message takes its briefing as it comes: there is none to show or skip.
    if (!agentId || linkedParts(spaceId)) return setBriefing(null);
    try {
      const res = await api(briefingUrl(spaceId));
      setBriefing(PendingBriefing.nullable().parse(await res.json()));
    } catch {
      // A blip keeps the last answer; the next read tries again.
    }
  }, [spaceId, agentId]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  return { briefing, refresh };
}

/**
 * The chip above the message box saying a briefing goes with your message, and what it covers. Clicking
 * it shows the briefing; its button skips it for this message, and once skipped, puts it back.
 */
export function BriefingChip({
  briefing,
  skipped,
  onSkip,
  onShow,
}: {
  briefing: PendingBriefing;
  skipped: boolean;
  onSkip: (skip: boolean) => void;
  onShow: () => void;
}) {
  const what = `${plural(briefing.agents, "subspace")} · ${plural(briefing.changes, "change")}`;
  return (
    <div className="ms-attached ms-briefing-chip" data-skipped={skipped || undefined} title={what}>
      <button type="button" className="ms-briefing-open" aria-haspopup="dialog" onClick={onShow}>
        <Glyph name="layers" />
        <span className="ms-attached-name">{skipped ? "No briefing" : "Briefing"}</span>
        {!skipped && <span className="ms-briefing-what">{what}</span>}
      </button>
      {skipped ? (
        <IconButton name="reset" label="Attach the briefing" className="ghost" onClick={() => onSkip(false)} />
      ) : (
        <IconButton name="x" label="Skip the briefing" className="ghost" onClick={() => onSkip(true)} />
      )}
    </div>
  );
}

/** The briefing that would go with your next message, written if none is ready yet. Looking doesn't send it. */
export function BriefingDialog({ spaceId, onClose }: { spaceId: string; onClose: () => void }) {
  const [briefing, setBriefing] = useState<BriefingText>();
  const [error, setError] = useState<string>();
  const load = useCallback(async () => {
    setError(undefined);
    try {
      const res = await api(`${briefingUrl(spaceId)}/text`);
      setBriefing(BriefingText.parse(await res.json()));
    } catch (e) {
      setError(errorText(e));
    }
  }, [spaceId]);
  useEffect(() => void load(), [load]);

  // Several subscriptions' briefings can go on one message.
  const text =
    briefing &&
    splitBriefings(briefing.text ?? "")
      .briefings.map(briefingBody)
      .join("\n\n");
  return (
    <Dialog title="Briefing" onClose={onClose}>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : text === undefined ? (
        <LoadingState label="Writing the briefing…" />
      ) : (
        <Markdown text={text || "Nothing to brief on."} />
      )}
    </Dialog>
  );
}
