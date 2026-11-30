import { PendingBriefing } from "@meatspace/shared";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { POLL_MS } from "../spaces/spaces";
import { Glyph, IconButton } from "../ui/Icon";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * What the briefing on top of your next message to the space's agent would cover, kept fresh while
 * it's shown; null when none would go. `refresh` reads it again now, e.g. after a message is sent.
 */
export function usePendingBriefing(spaceId: string, agentId: string | undefined) {
  const [briefing, setBriefing] = useState<PendingBriefing | null>(null);
  const refresh = useCallback(async () => {
    if (!agentId) return setBriefing(null);
    try {
      const res = await api(`/api/spaces/${encodeURIComponent(spaceId)}/agent/briefing`);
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
 * The chip above the message box saying a briefing goes with your message, and what it covers; its
 * button skips it for this message, and once skipped, puts it back.
 */
export function BriefingChip({
  briefing,
  skipped,
  onSkip,
}: {
  briefing: PendingBriefing;
  skipped: boolean;
  onSkip: (skip: boolean) => void;
}) {
  const what = `${plural(briefing.agents, "subspace")} · ${plural(briefing.changes, "change")}`;
  return (
    <div className="ms-attached ms-briefing-chip" data-skipped={skipped || undefined} title={what}>
      <Glyph name="layers" />
      <span className="ms-attached-name">{skipped ? "No briefing" : "Briefing"}</span>
      {!skipped && <span className="ms-briefing-what">{what}</span>}
      {skipped ? (
        <IconButton name="reset" label="Attach the briefing" className="ghost" onClick={() => onSkip(false)} />
      ) : (
        <IconButton name="x" label="Skip the briefing" className="ghost" onClick={() => onSkip(true)} />
      )}
    </div>
  );
}
