import type { WhatsNewReason } from "@meatspace/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { sayCall } from "../chat/meatspaceCall";
import { askedOf, isBlocked } from "../chat/Waiting";
import type { Space } from "../spaces/spaces";

/** News in a space you aren't looking at: what the alerts treat as news too (blocked, crashed, new updates). */
export type Activity = { spaceId: string; name: string; reason: WhatsNewReason; text?: string };

/** What a space's news is, so one that's news again with something else (a new request, another crash) counts as new. */
const signature = (s: Space) => (s.reason ? `${s.reason}:${s.waiting?.requestId ?? s.crash?.at ?? ""}` : "");

/** The spaces that became news since `seen` (a space id to its news signature), apart from `looking`. */
export function newActivity(seen: Map<string, string>, spaces: Space[], looking?: string): Activity[] {
  return spaces.flatMap((s) =>
    s.reason && s.id !== looking && seen.get(s.id) !== signature(s)
      ? [
          {
            spaceId: s.id,
            name: s.name,
            reason: s.reason,
            ...(isBlocked(s) && {
              text: askedOf(s, (call) => sayCall(call, (id) => spaces.find((o) => o.id === id)?.name)),
            }),
          },
        ]
      : [],
  );
}

/**
 * The news pop-ups: one per space that became news in a space you aren't looking at (the first read
 * only sets the baseline). A space you open, or whose news is gone, loses its pop-up.
 */
export function useActivity(spaces: Space[] | undefined, looking?: string) {
  const seen = useRef<Map<string, string>>(undefined);
  const [shown, setShown] = useState<Activity[]>([]);
  useEffect(() => {
    if (!spaces) return;
    const fresh = seen.current ? newActivity(seen.current, spaces, looking) : [];
    seen.current = new Map(spaces.map((s) => [s.id, signature(s)]));
    setShown((old) => {
      const kept = old.filter((a) => a.spaceId !== looking && spaces.find((s) => s.id === a.spaceId)?.reason);
      const next = [...kept.filter((a) => !fresh.some((f) => f.spaceId === a.spaceId)), ...fresh];
      return next.length === old.length && next.every((a, i) => a === old[i]) ? old : next;
    });
  }, [spaces, looking]);
  const dismiss = useCallback((id: string) => setShown((old) => old.filter((a) => a.spaceId !== id)), []);
  return { shown, dismiss };
}
